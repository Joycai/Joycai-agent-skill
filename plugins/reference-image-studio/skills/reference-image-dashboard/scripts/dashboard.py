#!/usr/bin/env python3
"""Build an offline reference-image project dashboard (Python 3.9+, stdlib)."""
import argparse
import base64
import copy
from datetime import datetime, timezone
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import types
import uuid
from urllib.parse import quote

IMAGE_TYPES = {'.png', '.jpg', '.jpeg', '.webp', '.gif'}
RESERVED = {'.studio', 'dashboard', 'training'}
SCRIPT = Path(__file__).resolve()
ASSETS = SCRIPT.parent.parent / 'assets'
# Workspace init uses runpy, while the local app launches Python with -I.
# Resolve the sibling module by trusted absolute path in both environments.
_spec = importlib.util.spec_from_file_location('studio_meta', SCRIPT.with_name('studio_meta.py'))
studio_meta = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(studio_meta)

_asset_spec = importlib.util.spec_from_file_location('studio_asset_ops', SCRIPT.with_name('asset_ops.py'))
_asset_ops = importlib.util.module_from_spec(_asset_spec)
_asset_spec.loader.exec_module(_asset_ops)

_render_spec = importlib.util.spec_from_file_location('studio_html_render', SCRIPT.with_name('html_render.py'))
_html_render = importlib.util.module_from_spec(_render_spec)
_render_spec.loader.exec_module(_html_render)


def local(root, value, *, fresh=False):
    if not isinstance(value, str) or not value or '\\' in value:
        raise ValueError('Expected a nonempty project-relative POSIX path')
    p = Path(value)
    if p.is_absolute() or '..' in p.parts or (p.parts and ':' in p.parts[0]) or '\0' in value:
        raise ValueError('Path must stay inside project: ' + value)
    scan = studio_meta.scanner.get()
    if scan and not fresh and root == scan.root:
        return scan.resolve(root / p)
    target = (root / p).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError('Symlink escapes project: ' + value)
    return target


def output_path(root, value):
    """Prevent links inside a project from redirecting generated output onto an original."""
    path = local(root, value, fresh=True)
    if path != root / value:
        raise ValueError('Unsafe output location: ' + value)
    return path


def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = content.encode('utf-8') if isinstance(content, str) else content
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        f.write(data)
    try:
        os.replace(temp, path)
        if studio_meta.scanner.get():
            studio_meta.scanner.get().published(path, data)
    finally:
        temp.unlink(missing_ok=True)


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def dump(path, data):
    atomic(path, json.dumps(data, ensure_ascii=False, indent=2) + '\n')


def read_categories(root):
    path = local(root, '.studio/categories.json')
    if not path.exists():
        return {'version': 1, 'groups': {
            name: ['设定原画', 'cosplay服装', '照片', '原画图']
            for name in ['基本', '变身服装', '私服·日常', '校服']
        }, 'assignments': {}}
    data = load(path)
    if not isinstance(data, dict) or data.get('version') != 1:
        raise ValueError('Unsupported categories.json version')
    groups, assignments = data.get('groups'), data.get('assignments')
    if not isinstance(groups, dict) or not isinstance(assignments, dict):
        raise ValueError('Invalid categories.json groups or assignments')
    for name, children in groups.items():
        if (not name.strip() or not isinstance(children, list)
                or not all(isinstance(child, str) and child.strip() for child in children)
                or len(set(children)) != len(children)):
            raise ValueError('Invalid category group: ' + name)
    for name, pair in assignments.items():
        local(root, name)
        if (not isinstance(pair, list) or len(pair) != 2
                or not all(isinstance(v, str) for v in pair) or pair[0] not in groups
                or (pair[1] and pair[1] not in groups[pair[0]])):
            raise ValueError('Invalid category assignment: ' + name)
    return data


def init(root, title=None):
    root = root.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    with studio_meta.locked(root):
        return _init(root, title)


def _init(root, title):
    for folder in ['references', 'inputs', 'tasks', 'retained', '.studio', 'dashboard']:
        local(root, folder).mkdir(exist_ok=True)
    path = output_path(root, '.studio/project.json')
    if not path.exists():
        dump(path, {'schema_version': 1, 'title': title or root.name,
                    'references': [], 'tasks': [], 'retained': [],
                    'scan_roots': ['references', 'inputs', 'tasks', 'retained']})
    return build(root, _locked=True)


def require(obj, fields, context):
    if not isinstance(obj, dict):
        raise ValueError(context + ': expected object')
    for key in fields:
        if not isinstance(obj.get(key), str) or not obj[key].strip():
            raise ValueError(context + ': missing string ' + key)


def unique(items, context):
    if not isinstance(items, list):
        raise ValueError(context + ': expected array')
    ids = []
    for item in items:
        require(item, ['id'], context)
        ids.append(item['id'])
    if len(ids) != len(set(ids)):
        raise ValueError(context + ': duplicate id')


def validate(project, tasks):
    if type(project.get('schema_version')) is not int or project['schema_version'] != 1:
        raise ValueError('Unsupported project schema_version')
    require(project, ['title'], 'project')
    archive_paths = []
    for entry in project.get('archives', []):
        require(entry, ['path', 'reason'], 'archive')
        if not isinstance(entry.get('archived'), bool):
            raise ValueError('archive.archived must be boolean')
        if 'deleted' in entry and not isinstance(entry['deleted'], bool):
            raise ValueError('archive.deleted must be boolean')
        if entry.get('deleted'):
            require(entry, ['deleted_at'], 'deleted archive')
            if not entry['archived'] or not any(h.get('action') == 'permanent-delete' for h in entry.get('history', [])):
                raise ValueError('Deleted archive requires archived state and permanent-delete history')
        archive_paths.append(entry['path'])
    if len(archive_paths) != len(set(archive_paths)):
        raise ValueError('Duplicate archive path')
    unique(tasks, 'tasks')
    outputs = {}
    for task in tasks:
        require(task, ['id', 'title', 'kind', 'status'], 'task')
        if task['status'] not in {'planned', 'running', 'completed', 'failed', 'cancelled', 'unknown'}:
            raise ValueError('Unknown task status: ' + task['status'])
        unique(task.get('steps', []), 'steps')
        for step in task.get('steps', []):
            require(step, ['id', 'version', 'status'], 'step')
            if step['status'] not in {'planned', 'running', 'completed', 'failed', 'cancelled', 'unknown'}:
                raise ValueError('Unknown step status')
            unique(step.get('outputs', []), 'outputs')
            for item in step.get('inputs', []):
                require(item, ['path', 'role'], 'input')
                if item.get('sent') is not None and not isinstance(item['sent'], bool):
                    raise ValueError('input.sent must be true, false or null')
            for item in step.get('outputs', []):
                require(item, ['id', 'path'], 'output')
                outputs[(task['id'], step['id'], item['id'])] = item
    for kind in ['references', 'retained']:
        unique(project.get(kind, []), kind)
        for item in project.get(kind, []):
            require(item, ['id', 'title', 'path', 'scope', 'status'], kind)
            if kind == 'references':
                require(item, ['source'], kind)
            allowed = {'confirmed', 'provisional', 'superseded'} if kind == 'references' else {'retained', 'superseded'}
            if item['status'] not in allowed:
                raise ValueError('Unknown ' + kind + ' status')
            if item['status'] in {'confirmed', 'retained'}:
                require(item, ['confirmation'], kind)
            origin = item.get('origin')
            if kind == 'retained' and not origin:
                raise ValueError('Retained result needs task/step/output origin')
            if origin:
                require(origin, ['task', 'step', 'output'], 'origin')
                if tuple(origin[k] for k in ['task', 'step', 'output']) not in outputs:
                    raise ValueError('Unknown origin: ' + str(origin))
    return outputs


def dimensions(path):
    """Best effort PNG/JPEG/GIF size without an image dependency."""
    try:
        with path.open('rb') as f:
            head = f.read(24)
            if head.startswith(b'\x89PNG\r\n\x1a\n'):
                return list(struct.unpack('>II', head[16:24]))
            if head[:6] in [b'GIF87a', b'GIF89a']:
                return list(struct.unpack('<HH', head[6:10]))
            if head[:2] == b'\xff\xd8':
                f.seek(2)
                while True:
                    byte = f.read(1)
                    if not byte:
                        break
                    if byte != b'\xff':
                        continue
                    marker = f.read(1)
                    while marker == b'\xff':
                        marker = f.read(1)
                    if marker in [b'\xd9', b'\xda', b'']:
                        break
                    if marker in [b'\xd8', b'\x01'] or 0xd0 <= marker[0] <= 0xd7:
                        continue
                    length = struct.unpack('>H', f.read(2))[0]
                    if marker[0] in [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]:
                        _, h, w = struct.unpack('>BHH', f.read(5))
                        return [w, h]
                    f.seek(length - 2, 1)
    except (OSError, ValueError, struct.error, IndexError):
        pass
    return None


def validate_paths(root, value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key == 'path':
                local(root, item)
            else:
                validate_paths(root, item)
    elif isinstance(value, list):
        for item in value:
            validate_paths(root, item)


def _image(path):
    scan = studio_meta.scanner.get()
    if scan:
        return scan.image(path, studio_meta.digest, dimensions)
    return studio_meta.digest(path), dimensions(path)


def validate_copies(root, project, tasks):
    def digest(path):
        scan = studio_meta.scanner.get()
        if scan and path.suffix.lower() in IMAGE_TYPES:
            scan.required.add(path.relative_to(root).as_posix())
            return _image(path)[0]
        return studio_meta.digest(path)

    output_map = validate(project, tasks)
    for item in project.get('retained', []):
        origin = item['origin']
        source = output_map[tuple(origin[k] for k in ['task', 'step', 'output'])]
        target_path, source_path = local(root, item['path']), local(root, source['path'])
        if (target_path != source_path and target_path.is_file() and source_path.is_file()
                and digest(target_path) != digest(source_path)):
            raise ValueError('Retained copy differs from its origin; register a new output: ' + item['id'])


def _task_paths(root, project):
    # Only task manifests are auto-discovered; arbitrary filenames never imply approval.
    names = list(project.get('tasks', []))
    names += sorted(p.relative_to(root).as_posix() for p in (root / 'tasks').glob('*/task.json'))
    return dict.fromkeys(local(root, name) for name in names)


def read_project(root):
    root = root.expanduser().resolve()
    project = load(local(root, '.studio/project.json'))
    for field in ['tasks', 'scan_roots']:
        if not isinstance(project.get(field, []), list):
            raise ValueError(field + ' must be an array')
    tasks = []
    for path in _task_paths(root, project):
        if studio_meta.scanner.get():
            studio_meta.scanner.get().required.add(path.relative_to(root).as_posix())
        task = load(path)
        task['_record'] = path.relative_to(root).as_posix()
        tasks.append(task)
    validate(project, tasks)
    validate_paths(root, project)
    validate_paths(root, tasks)
    for folder in project.get('scan_roots', []):
        local(root, folder)
    validate_copies(root, project, tasks)
    return project, tasks


def _scan_images(root, folder):
    # Prune independent training datasets and generated/cache files even when
    # scanning the entire workspace. Check aliases as well as resolved paths.
    def excluded(relative):
        parts = relative.parts
        return parts and (parts[0].casefold() in RESERVED or 'dashboard' in parts)

    directory = local(root, folder)
    if excluded(Path(folder)) or excluded(directory.relative_to(root)):
        return
    scan = studio_meta.scanner.get()
    if scan:
        scan.watch(directory)
    for parent, dirs, files in os.walk(directory):
        relative = Path(parent).relative_to(root)
        dirs[:] = sorted(d for d in dirs if not excluded(relative / d))
        if scan:
            for d in dirs:
                scan.watch(root / relative / d)
        for filename in sorted(files):
            if Path(filename).suffix.lower() in IMAGE_TYPES:
                path = local(root, (relative / filename).as_posix())
                if not excluded(path.relative_to(root)) and path.is_file():
                    yield path.relative_to(root).as_posix()


def _collect(root):
    """Collect the source of both dashboards, without creating files or thumbnails."""
    project, tasks = read_project(root)
    categories = read_categories(root)
    warnings, cache = [], {}
    archives = {local(root, x['path']).relative_to(root).as_posix(): x for x in project.get('archives', [])}

    def asset(name):
        path = local(root, name)
        name = path.relative_to(root).as_posix()
        if name in cache:
            return cache[name]
        entry = archives.get(name, {})
        deleted = entry.get('deleted', False)
        result = {'path': name, 'url': '../' + quote(name, safe='/'), 'exists': path.is_file(),
                  'deleted': deleted, 'deletion_reason': entry.get('reason', '') if deleted else '',
                  'deleted_at': entry.get('deleted_at') if deleted else None,
                  'archived': entry.get('archived', False)}
        if not result['exists']:
            if not deleted:
                warnings.append('Missing file: ' + name)
        else:
            if deleted:
                warnings.append('Marked deleted but file exists: ' + name)
            result['bytes'] = path.stat().st_size
            if path.suffix.lower() in IMAGE_TYPES:
                digest, size = _image(path)
                result.update(sha256=digest, dimensions=size, image=True)
        cache[name] = result
        return result

    def text_doc(doc):
        if not isinstance(doc, dict):
            raise ValueError('prompt/document must be an object')
        if doc.get('path'):
            path = local(root, doc['path'])
            if studio_meta.scanner.get():
                studio_meta.scanner.get().required.add(path.relative_to(root).as_posix())
            a = asset(doc['path'])
            return {**doc, 'asset': a, 'text': path.read_text(encoding='utf-8') if path.is_file() else '[文件缺失]'}
        return {**doc, 'text': doc.get('text', '[未记录]')}

    refs = copy.deepcopy(project.get('references', []))
    kept = copy.deepcopy(project.get('retained', []))
    for item in refs + kept:
        item['asset'] = asset(item['path'])
        item['documents'] = [text_doc(d) for d in item.get('documents', [])]
    markdown = {}
    for ref in refs:
        if Path(ref['path']).suffix.lower() == '.md':
            markdown[ref['path']] = text_doc({
                key: ref[key] for key in ('title', 'path', 'category', 'scope', 'status', 'source', 'confirmation')
                if key in ref
            })
    for ref in refs:
        for doc in ref['documents']:
            name = doc.get('path')
            if name and Path(name).suffix.lower() == '.md':
                markdown.setdefault(name, doc)
    for path in sorted(local(root, 'references').rglob('*')):
        if path.is_file() and path.suffix.lower() == '.md':
            name = path.relative_to(root).as_posix()
            if name not in markdown:
                markdown[name] = text_doc({'path': name, 'title': path.stem, 'status': 'unregistered'})

    for task in tasks:
        task['documents'] = [text_doc(d) for d in task.get('documents', [])]
        for step in task.get('steps', []):
            step['prompt'] = text_doc(step.get('prompt', {}))
            for item in step.get('inputs', []) + step.get('outputs', []):
                item['asset'] = asset(item['path'])
    unregistered = []
    for folder in project.get('scan_roots', []):
        for name in _scan_images(root, folder):
            if name not in cache:
                unregistered.append({'id': 'unregistered:' + name, 'title': Path(name).name,
                                     'path': name, 'asset': asset(name)})
    archived_items = [{**item, 'asset': asset(item['path'])} for item in archives.values() if item.get('archived')]
    payload = {'cover': project.get('cover', {}), 'categories': categories, 'archives': archived_items, 'title': project['title'], 'references': refs, 'tasks': tasks,
               'retained': kept, 'documents': list(markdown.values()),
               'unregistered': unregistered, 'warnings': warnings}
    return payload, project, cache


def _inventory(payload):
    """One row per source path, with every role retained for provenance."""
    rows = {}

    def add(item, source, link, step=None):
        asset = item['asset']
        name = asset['path']
        if Path(name).suffix.lower() not in IMAGE_TYPES or Path(name).parts[0].casefold() in RESERVED:
            return
        asset_id = (item.get('id') if isinstance(item.get('id'), str)
                    and item['id'].strip()
                    and not item['id'].startswith('unregistered:') else None)
        if name not in rows:
            row = {k: asset[k] for k in ('path', 'exists', 'archived', 'deleted', 'sha256', 'dimensions')
                   if k in asset}
            row.update(title=item.get('title') or Path(name).name, source=source, links=[])
            if asset_id:
                row['code'] = asset_id
            rows[name] = row
        row = rows[name]
        row['links'].append(link)
        if asset_id and (step is not None or 'code' not in row):
            row['code'] = asset_id
        # Prefer original generation provenance over secondary uses of the same file.
        if step is not None:
            row.update(title=item.get('title') or row['title'], source=source)
            for key, value in [('model', step.get('model')), ('prompt', step['prompt'].get('text'))]:
                if isinstance(value, str):
                    row[key] = value
                else:
                    row.pop(key, None)

    for kind in ['references', 'retained']:
        for item in payload[kind]:
            add(item, '参考资料' if kind == 'references' else '保留作品',
                {'kind': 'reference' if kind == 'references' else 'retained', 'id': item['id']})
    for task in payload['tasks']:
        for step in task.get('steps', []):
            location = {'task': task['id'], 'step': step['id']}
            for n, item in enumerate(step.get('inputs', [])):
                add(item, '输入 · ' + task['title'], {**location, 'kind': 'input', 'index': n})
            for item in step.get('outputs', []):
                add(item, task['title'] + ' · ' + step['version'],
                    {**location, 'kind': 'output', 'output': item['id']}, step)
    for item in payload['unregistered']:
        add(item, '未登记', {'kind': 'unregistered'})
    for item in payload['archives']:
        add(item, '已归档', {'kind': 'archive'})
    return list(rows.values())


def _state(root, payload, project, *, write=False, request=None, expected_fingerprint=None):
    inventory = _inventory(payload)
    # Include the expanded documents and prompts in the CAS baseline, never
    # thumbnail availability or the output HTML (which would invalidate itself).
    source = {'project': project, 'tasks': payload['tasks'], 'categories': payload['categories'],
              'references': payload['references'], 'retained': payload['retained'],
              'documents': payload['documents']}
    if write:
        state = studio_meta.sync(root, inventory, source, request=request,
                                 expected_fingerprint=expected_fingerprint)
    else:
        state = studio_meta.inspect(root, inventory, source)
    if studio_meta.scanner.get():
        studio_meta.scanner.get().remember(inventory, state, payload['warnings'])
    payload['warnings'].extend(state.get('warnings', []))
    return {**state, 'title': payload['title'], 'inventory': inventory, 'warnings': payload['warnings']}


def inspect(root):
    root = root.expanduser().resolve()
    payload, project, _ = _collect(root)
    return _state(root, payload, project)


def _host():
    return types.SimpleNamespace(**globals())


def _check_image_magic(data, ext):
    return _asset_ops.check_image_magic(data, ext)


def _verify_expected_fingerprint(root, expected, message):
    return _asset_ops.verify_expected_fingerprint(_host(), root, expected, message)


def _import_artwork(root, artwork, expected):
    return _asset_ops.import_artwork(_host(), root, artwork, expected)


def _import_file(root, spec, expected):
    return _asset_ops.import_file(_host(), root, spec, expected)


def _replace_file(root, spec, expected):
    return _asset_ops.replace_file(_host(), root, spec, expected)


def _apply_published_meta(root, rel_path, meta_patch, state):
    """Apply initial metadata or clear review_required right after a publish sync."""
    if not meta_patch:
        return state
    meta = copy.deepcopy(state['meta'])
    target_sample = next((s for s in meta['samples'] if s['path'] == rel_path), None)
    if target_sample is None:
        return state
    before = copy.deepcopy(meta)
    clear_review = bool(meta_patch.get('_clear_review_required'))
    if clear_review:
        target_sample.pop('review_required', None)
    if 'title' in meta_patch:
        target_sample['title'] = meta_patch['title']
    if 'category' in meta_patch:
        cat = meta_patch['category']
        if cat not in meta['categories']:
            meta['categories'].append(cat)
        target_sample['category'] = cat
    if 'subcategory' in meta_patch and target_sample.get('category'):
        sub = meta_patch['subcategory']
        subs = meta.setdefault('subcategories', {})
        parent_subs = subs.setdefault(target_sample['category'], [])
        if sub not in parent_subs:
            parent_subs.append(sub)
        target_sample['subcategory'] = sub
    if 'decision' in meta_patch:
        target_sample['decision'] = meta_patch['decision']
        target_sample.pop('review_required', None)
    if 'note' in meta_patch:
        target_sample['note'] = meta_patch['note']
    if meta == before:
        return state
    meta_path = studio_meta._control(root, 'meta.json')
    raw = studio_meta._bytes(meta_path)
    if raw is not None:
        meta['revision'] += 1
        studio_meta._validate(root, meta)
        backup = studio_meta._control(root, f"backups/meta-r{meta['revision'] - 1}-{uuid.uuid4()}.json")
        backup.parent.mkdir(exist_ok=True)
        studio_meta._atomic(backup, raw)
    else:
        studio_meta._validate(root, meta)
    encoded = studio_meta._encode(meta)
    studio_meta._atomic(meta_path, encoded)
    payload, project, _ = _collect(root)
    return _state(root, payload, project, write=False)


def sync(root, request=None, *, expected_fingerprint=None, quick=False,
         artwork=None, file_import=None, replacement=None):
    root = root.expanduser().resolve()
    with studio_meta.locked(root):
        scan = studio_meta.scanner.get()
        published = None
        if artwork is not None:
            published = _import_artwork(root, artwork, expected_fingerprint)
            expected_fingerprint = None  # publication changed the inventory
        elif file_import is not None:
            published = _import_file(root, file_import, expected_fingerprint)
            expected_fingerprint = None
        elif replacement is not None:
            published = _replace_file(root, replacement, expected_fingerprint)
            expected_fingerprint = None
        if scan:
            if quick and request:
                state = studio_meta.resume(root, request.get('fingerprint'), request)
                if state:
                    return {**state, 'patched': True}
            # An earlier background build may have published while waiting for the lock.
            scan.begin()
        payload, project, _ = _collect(root)
        state = _state(root, payload, project, write=True, request=request,
                       expected_fingerprint=expected_fingerprint)
        if published is not None:
            rel_path, meta_patch = published
            state = _apply_published_meta(root, rel_path, meta_patch, state)
        return state


def _thumbnails(root, assets):
    return _html_render.thumbnails(_host(), root, assets)


def _template():
    return _html_render.template(_host())


def _embedded(value):
    return _html_render.embedded(value)


def _render(template, state, payload=None, prefix=None):
    return _html_render.render(template, state, payload, prefix)


def _publish(root, state, template, rendered, categories=None):
    return _html_render.publish(_host(), root, state, template, rendered, categories)


def _incremental(root, expected_fingerprint):
    return _html_render.incremental(_host(), root, expected_fingerprint)


def build(root, *, _locked=False, as_json=False, expected_fingerprint=None, quick=False):
    root = root.expanduser().resolve()
    scan = studio_meta.scanner.get()
    background = bool(scan and expected_fingerprint and not _locked)
    if not _locked and not background:
        with studio_meta.locked(root):
            return build(root, _locked=True, as_json=as_json, expected_fingerprint=expected_fingerprint)
    if scan:
        if background and quick:
            result = _incremental(root, expected_fingerprint)
            if result:
                return result
        scan.begin()
    payload, project, cache = _collect(root)
    if background:
        state = _state(root, payload, project)
        if state['fingerprint'] != expected_fingerprint:
            raise studio_meta.Conflict('Project changed before rendering')
        if state['needs_sync'] or not state['initialized'] or not scan.ready:
            # A legacy caller may still require reconciliation or link resolution.
            with studio_meta.locked(root):
                return build(root, _locked=True, as_json=as_json,
                             expected_fingerprint=expected_fingerprint)
    else:
        state = _state(root, payload, project, write=True, expected_fingerprint=expected_fingerprint)
    payload['meta'] = state['meta']
    _thumbnails(root, cache.values())
    if scan:
        scan.dashboard_created()
    template = _template()
    rendered = _render(template, state, payload)
    if background:
        # Keep enumeration, decoding and serialization out of the editor's lock.
        with studio_meta.locked(root):
            _publish(root, state, template, rendered, payload['categories'])
    else:
        _publish(root, state, template, rendered, payload['categories'])
    if as_json:
        return {**state, 'needs_build': False}
    print('Dashboard: ' + str(root / 'dashboard/index.html'))
    print(f"{len(payload['references'])} references, {len(payload['tasks'])} tasks, "
          f"{len(payload['retained'])} retained, {len(payload['documents'])} Markdown documents, "
          f"{len(payload['unregistered'])} unregistered")
    for warning in payload['warnings']:
        print('Warning: ' + warning)
    return payload


def record(root, kind, filename):
    root = root.expanduser().resolve()
    with studio_meta.locked(root):
        _record(root, kind, filename)


def _record(root, kind, filename):
    project, _ = read_project(root)
    path = local(root, filename)
    item = load(path)
    if kind == 'task':
        if filename not in project.setdefault('tasks', []):
            project['tasks'].append(filename)
    else:
        require(item, ['id'], kind)
        key = {'reference': 'references', 'retained': 'retained'}[kind]
        items = project.setdefault(key, [])
        existing = next((i for i, r in enumerate(items) if r['id'] == item['id']), None)
        if existing is None:
            items.append(item)
        else:
            items[existing] = item
    # Validate candidate before replacing the registry or generated page.
    validate_paths(root, item)
    validate_copies(root, project, [load(path) for path in _task_paths(root, project)])
    registry = output_path(root, '.studio/project.json')
    before = registry.read_text(encoding='utf-8')
    dump(registry, project)
    try:
        build(root, _locked=True)
    except Exception:
        atomic(registry, before)
        raise


def repair(root, apply=False):
    spec = importlib.util.spec_from_file_location('studio_repair', SCRIPT.with_name('repair.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.diagnose_and_repair(sys.modules[__name__], root, apply=apply)


def delete_assets(root, paths, reason, include_protected=False):
    spec = importlib.util.spec_from_file_location('studio_lifecycle', SCRIPT.with_name('lifecycle.py'))
    module = importlib.util.module_from_spec(spec)
    # lifecycle.py imports 'dashboard'; ensure this module is resolvable.
    prev = sys.modules.get('dashboard')
    sys.modules['dashboard'] = sys.modules[__name__]
    try:
        spec.loader.exec_module(module)
        return module.delete(root, paths, reason, include_protected=include_protected, rebuild=False)
    finally:
        if prev is None:
            sys.modules.pop('dashboard', None)
        else:
            sys.modules['dashboard'] = prev


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['init', 'build', 'check', 'record', 'inspect', 'meta-init', 'meta-apply', 'repair', 'delete'])
    parser.add_argument('workspace', type=Path)
    parser.add_argument('--title')
    parser.add_argument('--kind', choices=['reference', 'task', 'retained'])
    parser.add_argument('--file', help='JSON record path relative to workspace')
    parser.add_argument('--json', action='store_true', help='Emit the workspace state as one JSON value')
    parser.add_argument('--apply', action='store_true', help='Back up and apply repair actions')
    parser.add_argument('--scan-json', action='store_true', help='Use trusted local app scan state from stdin')
    parser.add_argument('--stdin-json', action='store_true', help='Read the meta-apply operation from stdin')
    parser.add_argument('--expected-fingerprint', help='Only initialize or build the inspected project version')
    args = parser.parse_args()
    if args.apply and args.command != 'repair':
        parser.error('--apply is only valid for repair')
    if args.expected_fingerprint is not None and args.command not in ('meta-init', 'build'):
        parser.error('--expected-fingerprint is only valid for meta-init and build')
    root = args.workspace.expanduser().resolve()
    if args.json and args.command in ('init', 'record'):
        parser.error('--json is for inspect, check, meta-init, meta-apply, build, repair or delete')
    if args.scan_json and (args.stdin_json or not args.json or args.command not in (
            'inspect', 'build', 'meta-init', 'meta-apply')):
        parser.error('--scan-json requires --json and replaces --stdin-json for the local app')
    if not args.scan_json and args.stdin_json != (args.command in ('meta-apply', 'delete')):
        parser.error('meta-apply and delete require --stdin-json, no other command accepts it')
    scan = token = None
    try:
        if args.command == 'delete':
            body = json.load(sys.stdin.buffer)
            if not isinstance(body, dict):
                raise ValueError('Expected a delete request JSON object')
            paths = body.get('paths')
            reason = body.get('reason')
            include_protected = bool(body.get('include_protected', False))
            if not isinstance(paths, list) or not paths:
                raise ValueError('paths must be a nonempty array')
            result = delete_assets(root, paths, reason, include_protected=include_protected)
            if args.json:
                print(json.dumps(result, ensure_ascii=True, allow_nan=False))
            else:
                print(f"Deleted {len(result['deleted'])} asset(s); audit: {result['audit']}")
            return
        if args.command == 'repair':
            result = repair(root, apply=args.apply)
            if args.json:
                print(json.dumps(result, ensure_ascii=True, allow_nan=False))
            else:
                if result['valid'] and not result['applied']:
                    print('Project records valid')
                elif result['applied']:
                    print(f"Repaired {len(result['actions'])} issue(s); backups: {', '.join(result['backups']) or 'none'}")
                else:
                    print(f"Found {len(result['actions'])} repairable action(s), {len(result['unfixable'])} unfixable issue(s)")
                for action in result['actions']:
                    print(f"  [{action['code']}] {action['file']}: {action['summary']}")
                for issue in result['unfixable']:
                    print(f"  [unfixable] {issue['file']}: {issue['message']}")
            return
        if args.scan_json:
            body = json.load(sys.stdin.buffer)
            if not isinstance(body, dict):
                raise ValueError('Expected a scan request')
            spec = importlib.util.spec_from_file_location('scan_cache', SCRIPT.with_name('scan_cache.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            scan = module.Scan(root, body.get('cache'), studio_meta.Conflict)
            if args.command == 'inspect' and body.get('quick') is True and scan.unchanged(body.get('scope')):
                print('{"unchanged":true}')
                return
            if args.command == 'inspect':
                scan.begin()
            token = studio_meta.scanner.set(scan)
        if args.command == 'init':
            init(root, args.title)
            return
        if args.command == 'record':
            if not args.kind or not args.file:
                parser.error('record needs --kind and --file')
            record(root, args.kind, args.file)
            return
        if args.command == 'build':
            state = build(root, as_json=args.json, expected_fingerprint=args.expected_fingerprint,
                          quick=scan and body.get('quick') is True)
            if not args.json:
                return
        elif args.command == 'meta-apply':
            request = body.get('mutation') if scan else json.load(sys.stdin.buffer)
            if scan:
                scan.undo = body.get('undo') is True
            if not isinstance(request, dict):
                raise ValueError('Expected a meta-apply JSON object')
            state = sync(root, request, quick=scan and body.get('quick') is True)
        elif args.command == 'meta-init':
            state = sync(root, expected_fingerprint=args.expected_fingerprint,
                         artwork=body.get('artwork') if scan else None,
                         file_import=body.get('file_import') if scan else None,
                         replacement=body.get('replacement') if scan else None)
        else:
            state = inspect(root)
        if scan:
            state['scan'] = scan.finish()
        if args.json:
            print(json.dumps(state, ensure_ascii=True, allow_nan=False))
        else:
            if args.command == 'check':
                print('Project records valid')
            print(f"{state['title']}: {len(state['inventory'])} samples, revision {state['meta']['revision']}, "
                  f"needs_sync={state['needs_sync']}, needs_build={state['needs_build']}")
            for warning in state['warnings']:
                print('Warning: ' + warning)
    except studio_meta.Conflict as error:
        parser.exit(3, 'Conflict: ' + str(error) + '\n')
    except (ValueError, OSError, KeyError, TypeError, AttributeError, RuntimeError) as error:
        parser.exit(1, 'Error: ' + str(error) + '\n')
    finally:
        if token is not None:
            studio_meta.scanner.reset(token)


if __name__ == '__main__':
    main()
