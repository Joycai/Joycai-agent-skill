"""Portable, project-local sample metadata (Python 3.9+, stdlib only).

Readers do not acquire a lock or create files. Writers acquire locked() before
committing. Background builds can prepare outside the lock and recheck inputs.
"""
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import tempfile
import uuid


# Activated only for one --scan-json invocation. Normal CLI, imported Skill
# helpers and the lifecycle tools have no cache or extra filesystem side effects.
scanner = ContextVar('scanner', default=None)


class Conflict(ValueError):
    """A valid edit no longer applies to this version of the project."""


def digest(path):
    result = sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def _hash_json(data):
    data = json.dumps(data, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    return sha256(data.encode('utf-8')).hexdigest()


def _control(root, name):
    """Never follow a link in a write destination, even within the project."""
    path = root.resolve() / '.studio' / name
    if path.resolve() != path or path.is_symlink():
        raise ValueError('Unsafe .studio location: ' + name)
    return path


@contextmanager
def locked(root):
    # Keep a permanent inode. Removing the lock file would allow a delayed
    # waiter and a newly arrived writer to acquire different locks.
    path = _control(root, 'dashboard.lock')
    path.parent.mkdir(exist_ok=True)
    with path.open('a+b') as stream:
        if os.name == 'nt':
            import msvcrt
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX)
        # Closing the descriptor releases either lock, including on failure.
        yield


def _atomic(path, data):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
        if scanner.get():
            scanner.get().published(path, data)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def _bytes(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def _encode(data):
    return (json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8')


def _key(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('Expected nonempty string: ' + field)
    return value


def _check_path(root, path):
    parts = _key(path, 'sample.path').split('/')
    if (any(part in ('', '.', '..') for part in parts) or any(c in path for c in '\\:\x00')
            or parts[0].casefold() in ('.studio', 'dashboard')):
        raise ValueError('Unsafe sample path: ' + path)
    scan = scanner.get()
    target = scan.resolve(root / path) if scan else (root / path).resolve()
    if not target.is_relative_to(root) or target == root:
        raise ValueError('Sample path escapes project: ' + path)


def _valid_revision(value):
    return type(value) is int and 0 <= value <= 9007199254740991


def _valid_digest(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value) is not None


def _validate(root, meta):
    if not isinstance(meta, dict) or type(meta.get('schema_version')) is not int or meta['schema_version'] != 1:
        raise ValueError('Unsupported .studio/meta.json schema_version')
    _key(meta.get('project_id'), 'project_id')
    if not _valid_revision(meta.get('revision')):
        raise ValueError('Invalid meta revision')
    if 'last_operation_id' in meta:
        _key(meta['last_operation_id'], 'last_operation_id')
    if 'last_operation_sha256' in meta and not _valid_digest(meta['last_operation_sha256']):
        raise ValueError('Invalid last_operation_sha256')
    categories = meta.get('categories')
    if (not isinstance(categories, list)
            or not all(isinstance(c, str) and c.strip() and c != '未分类' for c in categories)
            or len(set(categories)) != len(categories)):
        raise ValueError('Invalid or duplicate meta categories')
    subcategories = None
    if 'subcategories' in meta:
        subcategories = meta['subcategories']
        if not isinstance(subcategories, dict):
            raise ValueError('Invalid meta subcategories')
        for parent, children in subcategories.items():
            if parent not in categories:
                raise ValueError('Unknown subcategory parent category: ' + str(parent))
            if (not isinstance(children, list)
                    or not all(isinstance(c, str) and c and c == c.strip() and c != '未分类' for c in children)
                    or len(set(children)) != len(children)):
                raise ValueError('Invalid or duplicate meta subcategories for: ' + parent)
    if not isinstance(meta.get('samples'), list):
        raise ValueError('Expected meta.samples array')
    ids, paths = set(), set()
    for index, sample in enumerate(meta['samples']):
        if not isinstance(sample, dict):
            raise ValueError(f'Invalid meta.samples[{index}]')
        path = sample.get('path')
        _check_path(root, path)
        if path in paths:
            raise ValueError('Duplicate sample path: ' + path)
        paths.add(path)
        if 'sample_id' in sample:
            key = _key(sample['sample_id'], 'sample_id')
            if key in ids:
                raise ValueError('Duplicate sample_id: ' + key)
            ids.add(key)
        if not isinstance(sample.get('title'), str) or not isinstance(sample.get('note'), str):
            raise ValueError('Sample title and note must be strings: ' + path)
        if sample.get('category') != '' and sample.get('category') not in categories:
            raise ValueError('Unknown sample category: ' + path)
        if 'subcategory' in sample:
            sub = sample['subcategory']
            if not isinstance(sub, str):
                raise ValueError('Sample subcategory must be a string: ' + path)
            if sub != '':
                if not sample.get('category'):
                    raise ValueError('Sample subcategory requires a category: ' + path)
                allowed_subs = (subcategories or {}).get(sample['category'], [])
                if sub not in allowed_subs:
                    raise ValueError('Unknown sample subcategory: ' + path)
        if sample.get('decision') not in ('pending', 'accepted', 'rejected'):
            raise ValueError('Invalid sample decision: ' + path)
        if 'content_sha256' in sample and (not isinstance(sample['content_sha256'], str)
                                           or not re.fullmatch('[0-9a-f]{64}', sample['content_sha256'])):
            raise ValueError('Invalid content_sha256: ' + path)
        if 'review_required' in sample and not isinstance(sample['review_required'], bool):
            raise ValueError('Invalid review_required: ' + path)
        if 'tile' in sample:
            raise ValueError('Reserved sample field tile: ' + path)


def _prepare(root, inventory, source):
    raw = _bytes(_control(root, 'meta.json'))
    stored = json.loads(raw) if raw is not None else None
    if raw is not None:
        _validate(root, stored)
        meta = deepcopy(stored)
    else:
        meta = {'schema_version': 1, 'project_id': str(uuid.uuid4()), 'revision': 0,
                'categories': [], 'samples': []}
    by_path = {s['path']: s for s in meta['samples']}
    hashes = {}
    for item in inventory:
        path = item['path']
        _check_path(root, path)
        if path in hashes:
            raise ValueError('Duplicate inventory path: ' + path)
        hashes[path] = None
        if path not in by_path:
            by_path[path] = {'path': path, 'title': item.get('title') or Path(path).name,
                             'category': '', 'decision': 'pending', 'note': ''}
            meta['samples'].append(by_path[path])
        if item['exists']:
            value = item.get('sha256') or digest(root / path)
            hashes[path] = value
            sample = by_path[path]
            if 'content_sha256' in sample and sample['content_sha256'] != value:
                sample.update(decision='pending', review_required=True)
            sample['content_sha256'] = value
    for path, sample in by_path.items():
        if 'sample_id' not in sample:
            # A read-only preview of new material has the same identifiers as
            # the subsequent persisted reconciliation for an initialized root.
            sample['sample_id'] = str(uuid.uuid5(uuid.NAMESPACE_URL, meta['project_id'] + '/' + path))
    _validate(root, meta)
    # Hash actual inputs, never preview-only identifiers. Preserve the raw meta
    # digest to detect concurrent edits even if the revision wasn't changed.
    source_hash = _hash_json([source, inventory, hashes])
    return raw, meta, source_hash, stored != meta


def _fingerprint(source_hash, raw):
    return _hash_json([source_hash, sha256(raw).hexdigest() if raw is not None else None])


def verify_revision(root, fingerprint):
    """Check the actual CAS bytes again before publishing prepared output."""
    raw = _bytes(_control(root, 'meta.json'))
    if raw is None or _fingerprint(scanner.get().source, raw) != fingerprint:
        raise Conflict('Metadata changed since the last scan')
    return raw


def _state(root, raw, meta, source_hash, needs_sync, inventory):
    if scanner.get():
        scanner.get().source = source_hash
    fingerprint = _fingerprint(source_hash, raw)
    marker_path = _control(root, 'dashboard-build.json')
    try:
        marker = json.loads(_bytes(marker_path) or b'{}')
    except ValueError:
        marker = None
    # An older skill can replace the HTML without knowing about the marker.
    page = root / 'dashboard/index.html'
    current = (isinstance(marker, dict) and marker.get('fingerprint') == fingerprint
               and page.resolve() == page and page.is_file() and marker.get('html_sha256') == digest(page))
    paths = {item['path'] for item in inventory}
    warnings = []
    for sample in meta['samples']:
        if sample['path'] not in paths:
            warnings.append('Unlinked sample: ' + sample['path'])
        if sample.get('review_required'):
            warnings.append('Content changed, review required: ' + sample['path'])
    return {'meta': meta, 'fingerprint': fingerprint, 'initialized': raw is not None,
            'needs_sync': needs_sync, 'needs_build': needs_sync or not current, 'warnings': warnings}


def inspect(root, inventory, source):
    """Return a merged preview. Its revision is always the on-disk CAS base."""
    root = root.resolve()
    raw, meta, source_hash, changed = _prepare(root, inventory, source)
    return _state(root, raw, meta, source_hash, changed, inventory)


def _apply(root, state, inventory, request):
    if not isinstance(request, dict) or set(request) - {
            'operation_id', 'base_revision', 'fingerprint', 'changes', 'categories', 'subcategories', 'category_op'}:
        raise ValueError('Invalid meta request fields')
    op = _key(request.get('operation_id'), 'operation_id')
    if not _valid_revision(request.get('base_revision')) or not isinstance(request.get('fingerprint'), str):
        raise ValueError('Expected base_revision and fingerprint')
    if not isinstance(request.get('changes'), list):
        raise ValueError('Expected changes array')
    meta = state['meta']
    operation_hash = _hash_json(request)
    if meta.get('last_operation_id') == op:
        if meta.get('last_operation_sha256') != operation_hash:
            raise Conflict('Operation ID reused with different arguments')
        return False
    if (not state['initialized'] or meta['revision'] != request['base_revision']
            or state['fingerprint'] != request['fingerprint']):
        raise Conflict('Project changed or not initialized; inspect again before applying')
    active = {item['path'] for item in inventory if not item.get('archived') and not item.get('deleted')}
    by_path = {s['path']: s for s in meta['samples']}
    before = deepcopy(meta)
    if 'category_op' in request:
        if request['changes']:
            raise ValueError('category_op cannot be combined with sample changes')
        cat_op = request['category_op']
        if not isinstance(cat_op, dict):
            raise ValueError('Invalid category_op')
        kind = cat_op.get('type')
        if kind == 'rename':
            if set(cat_op) != {'type', 'from', 'to'}:
                raise ValueError('Invalid rename category_op fields')
            src, dst = cat_op['from'], cat_op['to']
            if (not isinstance(src, str) or not src or src != src.strip()
                    or not isinstance(dst, str) or not dst or dst != dst.strip()):
                raise ValueError('Invalid category rename values')
            if src not in meta['categories']:
                raise ValueError('Category not found: ' + src)
            if dst == '未分类' or dst == src or dst in meta['categories']:
                raise ValueError('Invalid or duplicate target category: ' + dst)
            idx = meta['categories'].index(src)
            meta['categories'][idx] = dst
            if isinstance(meta.get('subcategories'), dict) and src in meta['subcategories']:
                meta['subcategories'][dst] = meta['subcategories'].pop(src)
            for sample in meta['samples']:
                if sample['category'] == src:
                    sample['category'] = dst
        elif kind == 'delete':
            if set(cat_op) != {'type', 'name'}:
                raise ValueError('Invalid delete category_op fields')
            name = cat_op['name']
            if not isinstance(name, str) or not name or name != name.strip():
                raise ValueError('Invalid category delete name')
            if name not in meta['categories']:
                raise ValueError('Category not found: ' + name)
            meta['categories'].remove(name)
            if isinstance(meta.get('subcategories'), dict):
                meta['subcategories'].pop(name, None)
            for sample in meta['samples']:
                if sample['category'] == name:
                    sample['category'] = ''
                    sample.pop('subcategory', None)
        elif kind == 'rename_sub':
            if set(cat_op) != {'type', 'category', 'from', 'to'}:
                raise ValueError('Invalid rename_sub category_op fields')
            parent, src, dst = cat_op['category'], cat_op['from'], cat_op['to']
            if (not isinstance(parent, str) or not parent or parent != parent.strip()
                    or not isinstance(src, str) or not src or src != src.strip()
                    or not isinstance(dst, str) or not dst or dst != dst.strip()):
                raise ValueError('Invalid subcategory rename values')
            if parent not in meta['categories']:
                raise ValueError('Category not found: ' + parent)
            subs = meta.get('subcategories') if isinstance(meta.get('subcategories'), dict) else {}
            parent_subs = subs.get(parent, [])
            if src not in parent_subs:
                raise ValueError('Subcategory not found: ' + src)
            if dst == '未分类' or dst == src or dst in parent_subs:
                raise ValueError('Invalid or duplicate target subcategory: ' + dst)
            idx = parent_subs.index(src)
            parent_subs[idx] = dst
            for sample in meta['samples']:
                if sample['category'] == parent and sample.get('subcategory') == src:
                    sample['subcategory'] = dst
        elif kind == 'delete_sub':
            if set(cat_op) != {'type', 'category', 'name'}:
                raise ValueError('Invalid delete_sub category_op fields')
            parent, name = cat_op['category'], cat_op['name']
            if (not isinstance(parent, str) or not parent or parent != parent.strip()
                    or not isinstance(name, str) or not name or name != name.strip()):
                raise ValueError('Invalid subcategory delete values')
            if parent not in meta['categories']:
                raise ValueError('Category not found: ' + parent)
            subs = meta.get('subcategories') if isinstance(meta.get('subcategories'), dict) else {}
            parent_subs = subs.get(parent, [])
            if name not in parent_subs:
                raise ValueError('Subcategory not found: ' + name)
            parent_subs.remove(name)
            if not parent_subs:
                subs.pop(parent, None)
            for sample in meta['samples']:
                if sample['category'] == parent and sample.get('subcategory') == name:
                    sample.pop('subcategory', None)
        elif kind == 'reorder':
            if set(cat_op) != {'type', 'order'}:
                raise ValueError('Invalid reorder category_op fields')
            order = cat_op['order']
            if (not isinstance(order, list)
                    or not all(isinstance(c, str) for c in order)
                    or len(order) != len(meta['categories'])
                    or len(set(order)) != len(order)
                    or set(order) != set(meta['categories'])):
                raise ValueError('Invalid category reorder values')
            meta['categories'] = list(order)
        elif kind == 'reorder_sub':
            if set(cat_op) != {'type', 'category', 'order'}:
                raise ValueError('Invalid reorder_sub category_op fields')
            parent = cat_op['category']
            if not isinstance(parent, str) or not parent or parent != parent.strip():
                raise ValueError('Invalid subcategory reorder category')
            if parent not in meta['categories']:
                raise ValueError('Category not found: ' + parent)
            subs = meta.get('subcategories') if isinstance(meta.get('subcategories'), dict) else {}
            parent_subs = subs.get(parent, [])
            order = cat_op['order']
            if (not isinstance(order, list)
                    or not all(isinstance(c, str) for c in order)
                    or len(order) != len(parent_subs)
                    or len(set(order)) != len(order)
                    or set(order) != set(parent_subs)):
                raise ValueError('Invalid subcategory reorder values')
            if parent_subs:
                subs[parent] = list(order)
        else:
            raise ValueError('Unsupported category_op')
    else:
        if 'categories' in request:
            meta['categories'] = request['categories']
        if 'subcategories' in request:
            meta['subcategories'] = request['subcategories']
    seen = set()
    is_undo = bool(scanner.get() and scanner.get().undo)
    for change in request['changes']:
        if not isinstance(change, dict) or set(change) != {'path', 'patch'}:
            raise ValueError('Expected change with path and patch')
        path, patch = change['path'], change['patch']
        allow_inactive_undo = (
            is_undo and isinstance(patch, dict) and bool(patch)
            and set(patch) <= {'category', 'subcategory'}
        )
        if not isinstance(path, str) or path in seen or (
            path not in (by_path if allow_inactive_undo else active)
        ):
            raise ValueError('Missing, inactive or duplicate change target: ' + str(path))
        seen.add(path)
        # Only the app's server-side inverse may restore a cleared review flag.
        fields = {'category', 'decision', 'note', 'subcategory'}
        if (is_undo and isinstance(patch, dict)
                and 'decision' in patch and patch.get('review_required') is True):
            fields.add('review_required')
        if not isinstance(patch, dict) or not patch or set(patch) - fields:
            raise ValueError('Expected only category, subcategory, decision or note: ' + path)
        old_category = by_path[path]['category']
        by_path[path].update(patch)
        if 'category' in patch and patch['category'] != old_category and 'subcategory' not in patch:
            by_path[path].pop('subcategory', None)
        if 'subcategory' in patch:
            sub_val = patch['subcategory']
            if not isinstance(sub_val, str):
                raise ValueError('Sample subcategory must be a string: ' + path)
            if sub_val == '':
                by_path[path].pop('subcategory', None)
            else:
                if sub_val != sub_val.strip() or sub_val == '未分类':
                    raise ValueError('Invalid sample subcategory: ' + sub_val)
                effective_cat = by_path[path]['category']
                if not effective_cat:
                    raise ValueError('Sample subcategory requires a category: ' + path)
                if 'subcategories' not in request:
                    subs = meta.setdefault('subcategories', {})
                    parent_subs = subs.setdefault(effective_cat, [])
                    if sub_val not in parent_subs:
                        parent_subs.append(sub_val)
        if 'decision' in patch and 'review_required' not in patch:
            by_path[path].pop('review_required', None)
    if meta == before:
        return False
    meta.update(last_operation_id=op, last_operation_sha256=operation_hash)
    return True


def sync(root, inventory, source, request=None, *, expected_fingerprint=None):
    """Reconcile, optionally apply a CAS edit, and commit under the caller's lock."""
    root = root.resolve()
    return _commit(root, inventory, *_prepare(root, inventory, source), request, expected_fingerprint)


def resume(root, fingerprint, request=None):
    """The last trusted scan validated these exact bytes and all dependencies.

    An edit only needs membership/archival status and the normal CAS writer.
    A build only needs the current metadata and path-based diagnostics.
    """
    scan = scanner.get()
    if not scan.resume(fingerprint):
        return None
    raw = verify_revision(root, fingerprint)
    meta = json.loads(raw)
    projection = scan.projection
    inactive = set(projection['inactive'])
    unlinked = set(projection['unlinked'])
    inventory = [{'path': s['path'], 'archived': s['path'] in inactive}
                 for s in meta['samples'] if s['path'] not in unlinked]
    if request is None:
        state = _state(root, raw, meta, scan.source, False, inventory)
    else:
        state = _commit(root, inventory, raw, meta, scan.source, False, request, fingerprint)
    state['warnings'] = projection['warnings'] + state['warnings']
    projection['fingerprint'] = state['fingerprint']
    return state


def _commit(root, inventory, raw, meta, source_hash, changed, request, expected_fingerprint):
    state = _state(root, raw, meta, source_hash, changed, inventory)
    if expected_fingerprint is not None and state['fingerprint'] != expected_fingerprint:
        raise Conflict('Project changed; inspect again before initializing or building')
    edited = request is not None and _apply(root, state, inventory, request)
    if not changed and not edited:
        return state
    path = _control(root, 'meta.json')
    if raw is not None:
        meta['revision'] += 1
        _validate(root, meta)
    if scanner.get():
        scanner.get().verify()
    if raw is not None:
        backup = _control(root, f"backups/meta-r{meta['revision'] - 1}-{uuid.uuid4()}.json")
        backup.parent.mkdir(exist_ok=True)
        _atomic(backup, raw)
    encoded = _encode(meta)
    if _bytes(path) != raw:
        raise Conflict('Metadata changed during update')
    _atomic(path, encoded)
    if _bytes(path) != encoded:
        raise Conflict('Metadata changed after update')
    return _state(root, encoded, meta, source_hash, False, inventory)


def mark_built(root, state):
    """Record the published version only after a successful atomic HTML build."""
    path = _control(root, 'dashboard-build.json')
    page = root.resolve() / 'dashboard/index.html'
    if page.resolve() != page or not page.is_file():
        raise ValueError('Invalid dashboard build destination')
    encoded = _encode({'fingerprint': state['fingerprint'], 'revision': state['meta']['revision'],
                       'html_sha256': digest(page)})
    if _bytes(path) != encoded:
        _atomic(path, encoded)
