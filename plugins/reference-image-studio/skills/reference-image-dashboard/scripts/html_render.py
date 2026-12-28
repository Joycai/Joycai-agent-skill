"""Offline HTML rendering, thumbnail generation, and publishing helpers for dashboard.py."""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time


def thumbnails(host, root, assets):
    directory = host.output_path(root, 'dashboard/thumbnails')
    directory.mkdir(parents=True, exist_ok=True)
    sips = shutil.which('/usr/bin/sips') if sys.platform == 'darwin' else None
    app = host.studio_meta.scanner.get()
    paths = {}
    if app:
        for asset in assets:
            if asset.get('image') and asset['exists']:
                name = asset['sha256'] + '.jpg'
                if name not in paths:
                    paths[name] = host.output_path(root, 'dashboard/thumbnails/' + name)
        if sips and sum(not path.exists() for path in paths.values()) > 100:
            sips = None
        deadline = time.monotonic() + 20
    for asset in assets:
        if not asset.get('image') or not asset['exists']:
            continue
        name = asset['sha256'] + '.jpg'
        thumb = paths[name] if app else host.output_path(root, 'dashboard/thumbnails/' + name)
        if sips and not thumb.exists() and (not app or time.monotonic() < deadline):
            temp = None
            try:
                with tempfile.NamedTemporaryFile(dir=directory, suffix='.jpg', delete=False) as f:
                    temp = Path(f.name)
                subprocess.run([sips, '-s', 'format', 'jpeg', '-Z', '640',
                                str(host.local(root, asset['path'], fresh=True)), '--out', str(temp)],
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=max(0.01, deadline - time.monotonic()) if app else 20)
                if app:
                    app.verify_image(asset['path'])
                if not host.output_path(root, 'dashboard/thumbnails/' + name).exists():
                    os.replace(temp, thumb)
            except (OSError, subprocess.SubprocessError):
                pass
            finally:
                if temp:
                    temp.unlink(missing_ok=True)
        asset['thumb'] = 'thumbnails/' + name if thumb.is_file() else asset['url']


def template(host):
    assets = host.ASSETS
    tpl = (assets / 'index.html').read_text(encoding='utf-8')
    tpl = tpl.replace('/*__CATEGORY_EDITOR__*/', (assets / 'categories.js').read_text(encoding='utf-8'))
    for marker, filename in [('/*__STUDIO_CSS__*/', 'studio.css'), ('/*__STUDIO_JS__*/', 'studio.js')]:
        tpl = tpl.replace(marker, (assets / filename).read_text(encoding='utf-8'))
    return tpl


def embedded(value):
    encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
    return encoded.replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')


def render(tpl, state, payload=None, prefix=None):
    before, after = tpl.split('/*__PROJECT_DATA__*/')
    if prefix is None:
        static = {k: v for k, v in payload.items() if k not in ('warnings', 'meta')}
        prefix = (before + embedded(static)[:-1] + ', ').encode()
    suffix = embedded({'warnings': state['warnings'], 'meta': state['meta']})[1:]
    return prefix + (suffix + after).encode(), len(prefix)


def publish(host, root, state, tpl, rendered, categories=None):
    studio_meta = host.studio_meta
    scan = studio_meta.scanner.get()
    if scan:
        scan.verify()
        studio_meta.verify_revision(root, state['fingerprint'])
        if template(host) != tpl:
            raise studio_meta.Conflict('Renderer changed during build')
    if categories is not None:
        category_file = host.output_path(root, '.studio/categories.json')
        if not category_file.exists():
            host.dump(category_file, categories)
    page, offset = rendered
    host.atomic(host.output_path(root, 'dashboard/index.html'), page)
    studio_meta.mark_built(root, state)
    if scan:
        scan.page = {'source': scan.source, 'offset': offset, 'size': len(page),
                     'sha256': sha256(page).hexdigest(),
                     'template': sha256(tpl.encode()).hexdigest(),
                     'thumbnails': scan.thumbnail_stamp()}


def incremental(host, root, expected_fingerprint):
    studio_meta = host.studio_meta
    scan = studio_meta.scanner.get()
    baseline = scan.page
    projection = scan.previous.get('projection')
    if (not baseline or not projection or baseline['source'] != projection['source']
            or projection['fingerprint'] != expected_fingerprint):
        return None
    tpl = template(host)
    page = host.output_path(root, 'dashboard/index.html')
    if (not page.is_file() or baseline.get('size') != page.stat().st_size
            or baseline['template'] != sha256(tpl.encode()).hexdigest()
            or baseline['thumbnails'] != scan.thumbnail_stamp()):
        return None
    raw = page.read_bytes()
    if sha256(raw).hexdigest() != baseline['sha256']:
        return None
    state = studio_meta.resume(root, expected_fingerprint)
    if not state:
        return None
    rendered = host._render(tpl, state, prefix=raw[:baseline['offset']])
    with studio_meta.locked(root):
        publish(host, root, state, tpl, rendered)
    return {'incremental': True, 'fingerprint': state['fingerprint']}
