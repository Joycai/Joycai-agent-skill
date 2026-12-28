"""Asset validation, import, replacement, and deletion helpers for dashboard.py."""
import base64
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import tempfile
import uuid


def check_image_magic(data, ext):
    if ext == '.png':
        if not data.startswith(b'\x89PNG\r\n\x1a\n'):
            return False
        # Reject animated PNG (acTL chunk before first IDAT)
        pos = 8
        while pos + 12 <= len(data):
            length = int.from_bytes(data[pos:pos + 4], 'big')
            chunk = data[pos + 4:pos + 8]
            if chunk == b'acTL':
                return False
            if chunk == b'IDAT':
                break
            pos += 12 + length
        return True
    if ext in ('.jpg', '.jpeg'):
        return data.startswith(b'\xff\xd8\xff')
    if ext == '.gif':
        return data.startswith((b'GIF87a', b'GIF89a'))
    if ext == '.webp':
        return len(data) >= 12 and data[:4] == b'RIFF' and data[8:12] == b'WEBP'
    return False


def verify_expected_fingerprint(host, root, expected, message):
    studio_meta = host.studio_meta
    scan = studio_meta.scanner.get()
    prior = (scan.previous.get('projection') or {}) if scan else {}
    if not scan or prior.get('fingerprint') != expected or not scan.unchanged(None):
        token = studio_meta.scanner.set(None)
        try:
            current = host.inspect(root)
            if not current['initialized'] or current['fingerprint'] != expected:
                raise studio_meta.Conflict(message)
        finally:
            studio_meta.scanner.reset(token)


def import_artwork(host, root, artwork, expected):
    """Publish one approved image and its provenance as an ordinary Skill task."""
    studio_meta = host.studio_meta
    if not expected or not isinstance(artwork, dict):
        raise ValueError('Missing artwork approval')
    run = str(uuid.UUID(artwork['run']))
    engine, prompt = artwork['engine'], artwork['prompt']
    if (not isinstance(engine, str)
            or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,31}', engine)
            or not isinstance(prompt, str)
            or not 0 < len(prompt) <= 4000):
        raise ValueError('Invalid artwork source')
    png = base64.b64decode(artwork['png'], validate=True)
    if (not png.startswith(b'\x89PNG\r\n\x1a\n') or len(png) > 32 * 1024 * 1024
            or sha256(png).hexdigest() != artwork['sha256']):
        raise ValueError('Invalid artwork bytes')
    source = artwork.get('source')
    sources = artwork.get('sources')
    if sources is not None:
        if not isinstance(sources, list) or not 1 <= len(sources) <= 8:
            raise ValueError('Invalid artwork sources')
    input_paths = []
    if source is not None:
        if not isinstance(source, str):
            raise ValueError('Invalid artwork source path')
        host.local(root, source, fresh=True)
        input_paths.append(source)
    if sources is not None:
        for src in sources:
            if not isinstance(src, str):
                raise ValueError('Invalid artwork source path')
            host.local(root, src, fresh=True)
            if src not in input_paths:
                input_paths.append(src)
    mode = artwork.get('mode')
    if mode is not None and mode not in ('edit', 'generate'):
        raise ValueError('Invalid artwork mode')
    if mode is None:
        is_edit = bool(source is not None or input_paths)
    else:
        is_edit = (mode == 'edit' and bool(input_paths))
    inputs = []
    for idx, src in enumerate(input_paths):
        role = 'source' if (is_edit and idx == 0) else 'reference'
        inputs.append({'path': src, 'role': role, 'sent': True})
    name = 'ai-' + run
    title = ('修改图片' if is_edit else '生成图片') + ' · ' + engine
    task = {'id': name, 'kind': 'edit' if is_edit else 'generate', 'title': title,
            'status': 'completed', 'steps': [{
                'id': 'image', 'version': 'v1', 'status': 'completed',
                'model': engine + ' CLI', 'prompt': {'text': prompt},
                'inputs': inputs,
                'outputs': [{'id': 'result', 'path': f'tasks/{name}/result.png',
                             'title': title + ' · ' + run[:8]}]}]}
    initial_patch = {}
    cat = artwork.get('category')
    sub = artwork.get('subcategory')
    if isinstance(cat, str) and cat.strip() and cat.strip() != '未分类':
        initial_patch['category'] = cat.strip()
    if isinstance(sub, str) and sub.strip() and sub.strip() != '未分类':
        initial_patch['subcategory'] = sub.strip()
    tasks = host.output_path(root, 'tasks')
    target = host.output_path(root, 'tasks/' + name)
    if target.exists():
        raise studio_meta.Conflict('Task already exists')
    with tempfile.TemporaryDirectory(dir=host.output_path(root, '.studio')) as temp:
        stage = Path(temp) / name
        stage.mkdir()
        (stage / 'result.png').write_bytes(png)
        (stage / 'task.json').write_text(json.dumps(task, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        verify_expected_fingerprint(host, root, expected, 'Project changed before importing the image')
        tasks.mkdir(exist_ok=True)
        if host.output_path(root, 'tasks/' + name).exists():
            raise studio_meta.Conflict('Task already exists')
        stage.rename(target)
    return f'tasks/{name}/result.png', initial_patch


def import_file(host, root, spec, expected):
    """Import an approved image file into an allowed project directory."""
    studio_meta = host.studio_meta
    if not expected or not isinstance(spec, dict):
        raise ValueError('Missing file import approval')
    token = studio_meta.scanner.set(None)
    try:
        project, _ = host.read_project(root)
    finally:
        studio_meta.scanner.reset(token)
    allowed_roots = project.get('scan_roots', ['references', 'inputs', 'tasks', 'retained'])
    directory = spec.get('directory')
    if not isinstance(directory, str) or not directory.strip():
        raise ValueError('Invalid import directory')
    directory = directory.strip()
    if (directory.startswith('/') or '\\' in directory or ':' in directory or '\x00' in directory
            or any(part in ('', '.', '..') for part in directory.split('/') if directory != '.')):
        raise ValueError('Unsafe import directory: ' + directory)
    if directory.split('/')[0].casefold() in ('.studio', 'dashboard'):
        raise ValueError('Disallowed import directory: ' + directory)
    if directory not in allowed_roots:
        raise ValueError('Import directory is not in scan_roots: ' + directory)
    filename = spec.get('filename')
    if (not isinstance(filename, str) or not filename or filename in ('.', '..')
            or any(c in filename for c in '/\\:\x00')):
        raise ValueError('Invalid import filename')
    ext = Path(filename).suffix.lower()
    if ext not in host.IMAGE_TYPES:
        raise ValueError('Unsupported image extension: ' + ext)
    if directory != '.':
        host.output_path(root, directory)
    rel_path = filename if directory == '.' else f'{directory}/{filename}'
    target = host.output_path(root, rel_path)
    if target.exists():
        raise studio_meta.Conflict('Target file already exists: ' + rel_path)
    data = base64.b64decode(spec['bytes'], validate=True)
    if not (0 < len(data) <= 32 * 1024 * 1024):
        raise ValueError('Invalid import file size')
    digest = sha256(data).hexdigest()
    if digest != spec.get('sha256'):
        raise ValueError('Import file checksum mismatch')
    if not check_image_magic(data, ext):
        raise ValueError('Image bytes do not match extension: ' + ext)
    meta_patch = {}
    title = spec.get('title')
    if title is not None:
        if not isinstance(title, str):
            raise ValueError('Invalid import title')
        if title.strip():
            meta_patch['title'] = title.strip()
    cat = spec.get('category')
    if cat is not None:
        if not isinstance(cat, str):
            raise ValueError('Invalid import category')
        if cat.strip() and cat.strip() != '未分类':
            meta_patch['category'] = cat.strip()
    sub = spec.get('subcategory')
    if sub is not None:
        if not isinstance(sub, str):
            raise ValueError('Invalid import subcategory')
        if sub.strip() and sub.strip() != '未分类':
            meta_patch['subcategory'] = sub.strip()
    decision = spec.get('decision')
    if decision is not None:
        if decision not in ('pending', 'accepted', 'rejected'):
            raise ValueError('Invalid import decision')
        meta_patch['decision'] = decision
    note = spec.get('note')
    if note is not None:
        if not isinstance(note, str):
            raise ValueError('Invalid import note')
        meta_patch['note'] = note

    verify_expected_fingerprint(host, root, expected, 'Project changed before importing the file')
    if target.exists():
        raise studio_meta.Conflict('Target file already exists: ' + rel_path)
    host.atomic(target, data)
    if directory == 'references':
        registry = host.output_path(root, '.studio/project.json')
        try:
            current_proj = host.load(registry)
            refs = current_proj.setdefault('references', [])
            if not any(r.get('path') == rel_path for r in refs):
                ref_id = 'ref-' + digest[:12]
                existing_ids = {r.get('id') for r in refs}
                suffix = 2
                while ref_id in existing_ids:
                    ref_id = f'ref-{digest[:12]}-{suffix}'
                    suffix += 1
                refs.append({
                    'id': ref_id,
                    'title': meta_patch.get('title') or Path(filename).stem,
                    'path': rel_path,
                    'scope': 'reference',
                    'status': 'provisional',
                    'source': 'local-import',
                })
                host.dump(registry, current_proj)
        except Exception:
            target.unlink(missing_ok=True)
            raise
    return rel_path, meta_patch


def replace_file(host, root, spec, expected):
    """Replace an existing image atomically with backup and audit trail."""
    studio_meta = host.studio_meta
    if not expected or not isinstance(spec, dict):
        raise ValueError('Missing replacement approval')
    raw_path = spec.get('path')
    target = host.local(root, raw_path, fresh=True)
    norm_path = target.relative_to(root.resolve()).as_posix()
    if norm_path.split('/')[0].casefold() in ('.studio', 'dashboard'):
        raise ValueError('Disallowed replacement path: ' + norm_path)
    ext = target.suffix.lower()
    if ext not in host.IMAGE_TYPES:
        raise ValueError('Unsupported image extension: ' + ext)
    if target.is_symlink() or target != root.resolve() / norm_path or not target.is_file():
        raise ValueError('Replacement target must be a regular non-symlink file: ' + norm_path)
    old_bytes = target.read_bytes()
    old_sha = sha256(old_bytes).hexdigest()
    if old_sha != spec.get('expected_target_sha256'):
        raise studio_meta.Conflict('Target image changed before replacement')
    data = base64.b64decode(spec['bytes'], validate=True)
    if not (0 < len(data) <= 32 * 1024 * 1024):
        raise ValueError('Invalid replacement file size')
    new_sha = sha256(data).hexdigest()
    if new_sha != spec.get('sha256'):
        raise ValueError('Replacement file checksum mismatch')
    if not check_image_magic(data, ext):
        raise ValueError('Image bytes do not match extension: ' + ext)
    reason = spec.get('reason')
    if not isinstance(reason, str) or not 0 < len(reason.strip()) <= 300:
        raise ValueError('Replacement reason must be 1..300 characters')
    reason = reason.strip()

    verify_expected_fingerprint(host, root, expected, 'Project changed before replacing the file')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup_rel = f'.studio/backups/replaced/{stamp}-{old_sha[:8]}-{target.name}'
    backup_path = host.output_path(root, backup_rel)
    host.atomic(backup_path, old_bytes)
    host.atomic(target, data)
    audit_path = host.output_path(root, '.studio/replace-audit.json')
    audit_records = host.load(audit_path) if audit_path.exists() else []
    if not isinstance(audit_records, list):
        audit_records = []
    audit_records.append({
        'at': datetime.now(timezone.utc).isoformat(),
        'path': norm_path,
        'reason': reason,
        'old_sha256': old_sha,
        'new_sha256': new_sha,
        'bytes': len(data),
        'backup': backup_rel,
    })
    host.dump(audit_path, audit_records)
    meta_patch = {'_clear_review_required': True}
    for key in ('category', 'subcategory', 'decision', 'note'):
        if key in spec and spec[key] is not None:
            meta_patch[key] = spec[key]
    return norm_path, meta_patch
