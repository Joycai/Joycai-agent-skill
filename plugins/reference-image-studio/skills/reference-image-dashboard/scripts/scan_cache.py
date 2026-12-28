"""Private, opt-in stdin bridge for Framebase's trusted, per-project SQLite cache.

Never load a cache from the image project. Keep just signatures, hashes,
dimensions, path-based status and offsets, never document or image contents.
Timestamps/inodes are strings so JavaScript cannot truncate them.
"""
from hashlib import sha256
import json
import os
import stat
from pathlib import Path

VERSION = 2
OUTPUTS = ('.studio/meta.json', '.studio/categories.json', '.studio/dashboard-build.json',
           'dashboard/index.html')


def _checksum(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _stamp(path, watch=False, root=False):
    try:
        s = os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return '-'
    # lstat on a junction can otherwise look like a normal Windows directory.
    identity = f'{s.st_dev}:{s.st_ino}:{s.st_mode}'
    if stat.S_ISLNK(s.st_mode) or getattr(s, 'st_file_attributes', 0) & 0x400:
        return 'l' + identity + f':{s.st_mtime_ns}:{s.st_ctime_ns}'
    if stat.S_ISDIR(s.st_mode):
        if not watch:
            return 'd' + identity
        if root:
            # Creating dashboard/ is a normal side effect of build when scanning ".".
            # Include names and types; replacing a watched subdirectory is checked
            # separately. Ignore the very same reserved roots as the image walker.
            with os.scandir(path) as stream:
                children = sorted((entry.name, entry.is_dir(follow_symlinks=False))
                                  for entry in stream if entry.name.casefold() not in
                                  {'.studio', 'dashboard', 'training'})
            return 'w' + identity + ':' + _checksum(children)
    return ('w' if stat.S_ISDIR(s.st_mode) else 'f') + identity + f':{s.st_size}:{s.st_mtime_ns}:{s.st_ctime_ns}'


class Scan:
    def __init__(self, root, cache, conflict):
        self.root = root
        self.conflict = conflict
        self.identity = sha256(os.fsencode(root)).hexdigest()
        self.previous = {}
        if isinstance(cache, dict):
            cache = cache.copy()
            checksum = cache.pop('checksum', None)
            if (cache.get('version') in (1, VERSION) and cache.get('root') == self.identity
                    and checksum == _checksum(cache)):
                self.previous = cache
                if cache['version'] == 1:
                    # Reuse v1 image signatures during the first v2 enumeration,
                    # without accepting a render baseline from an older format.
                    self.previous.update(ready=False, page=None, projection=None)
        self.entries = {}
        self.checked = set()
        self.images = {}
        self.required = set()
        self.hashed = self.reused = 0
        self.ready = True
        self.undo = False
        self.source = None
        self.projection = None
        self.page = self.previous.get('page')

    def _check(self, entries, skip=None):
        # Check ancestors first. A replaced directory or a new link invalidates
        # the subtree before any children are probed, even for a scoped check.
        base = os.fspath(self.root)
        for name in sorted(entries, key=lambda n: n.count('/') + (n != '.')):
            if skip and name in skip:
                continue
            expected = entries[name]
            if (not name or '\\' in name or ':' in name or name.startswith('/') or '..' in name.split('/')):
                return False
            actual = _stamp(os.path.join(base, name), expected.startswith('w'), name == '.')
            # A first background render may create its output directory during
            # a foreground scan. Keep checking the page and all other children.
            if name == 'dashboard' and expected == '-' and actual.startswith('d'):
                continue
            if actual != expected:
                return False
        return True

    def unchanged(self, scope):
        old = self.previous
        if not old.get('ready') or not old.get('entries'):
            return False
        skip = None
        if scope is not None:
            if not isinstance(scope, list) or not all(isinstance(name, str) for name in scope):
                raise ValueError('Expected a list of project-relative image paths')
            if not scope or not set(scope).issubset(old['images']):
                return False
            skip = set(old['images']).difference(scope, old['required'])
        return self._check(old['entries'], skip)

    def resume(self, fingerprint):
        """Restore only a reconciled inventory for the exact inspected revision."""
        projection = self.previous.get('projection')
        if (not fingerprint or not projection or projection['fingerprint'] != fingerprint
                or not self.unchanged(None)):
            return False
        self.entries = self.previous['entries'].copy()
        self.images = self.previous['images']
        self.required = set(self.previous['required'])
        self.reused = len(self.images)
        self.projection = projection
        self.source = projection['source']
        return True

    def remember(self, inventory, state, warnings):
        if not state['initialized'] or state['needs_sync']:
            return
        linked = {item['path'] for item in inventory}
        # Only renderer-generated warnings containing file paths are reusable.
        if not all(w.startswith(('Missing file: ', 'Marked deleted but file exists: '))
                   for w in warnings):
            return
        self.projection = {
            'source': self.source, 'fingerprint': state['fingerprint'],
            'inactive': [item['path'] for item in inventory if item['archived'] or item['deleted']],
            'unlinked': [s['path'] for s in state['meta']['samples'] if s['path'] not in linked],
            'warnings': warnings.copy(),
        }

    def thumbnail_stamp(self):
        return _stamp(self.root / 'dashboard/thumbnails', watch=True)

    def verify_image(self, name):
        if self.entries.get(name) != _stamp(self.root / name):
            raise self.conflict('Image changed during thumbnail generation: ' + name)

    def dashboard_created(self):
        if self.entries.get('dashboard') == '-':
            mark = _stamp(self.root / 'dashboard')
            if not mark.startswith('d'):
                raise self.conflict('Unexpected dashboard output directory')
            self.entries['dashboard'] = mark

    def begin(self):
        for name in ('.studio/project.json', *OUTPUTS):
            self.resolve(self.root / name)
        # Only these trees have implicit non-image discovery. Scan roots are
        # tracked by the image walker itself before opening each directory.
        for name in ('tasks', 'references'):
            base = self.root / name
            self.watch(base)
            for parent, dirs, _ in os.walk(base):
                for d in dirs:
                    self.watch(Path(parent) / d)
                if name == 'tasks':
                    break

    def resolve(self, path):
        """Validate each component; links fall back to the Skill's full resolver."""
        if path in self.checked and self.ready:
            return path
        name = path.relative_to(self.root).as_posix()
        if name != '.' and path.parent not in self.checked:
            self.resolve(path.parent)
        if name not in self.entries:
            self.entries[name] = _stamp(path)
        self.checked.add(path)
        if self.entries[name].startswith('l') or not self.ready:
            self.ready = False
            target = path.resolve()
            if not target.is_relative_to(self.root):
                raise ValueError('Symlink escapes project: ' + name)
            return target
        return path

    def watch(self, path):
        self.resolve(path)
        name = path.relative_to(self.root).as_posix()
        before = self.entries[name]
        if before.startswith('d'):
            self.entries[name] = _stamp(path, True, name == '.')

    def image(self, path, digest, dimensions):
        name = path.relative_to(self.root).as_posix()
        if name in self.images:
            return self.images[name]
        sig = _stamp(path)
        if sig != self.entries.setdefault(name, sig):
            raise self.conflict('Image changed during scan: ' + name)
        if (sig.startswith('f') and self.previous.get('entries', {}).get(name) == sig
                and name in self.previous['images']):
            result = self.previous['images'][name]
            self.reused += 1
        else:
            if path.resolve() != path:
                raise self.conflict('Image moved during scan: ' + name)
            result = [digest(path), dimensions(path)]
            self.hashed += 1
            if _stamp(path) != sig:
                raise self.conflict('Image changed during scan: ' + name)
        self.images[name] = result
        return result

    def published(self, path, data):
        # Only refresh marks for bytes this invocation actually published.
        name = path.relative_to(self.root).as_posix()
        if name not in OUTPUTS:
            return
        mark = _stamp(path)
        if not mark.startswith('f') or path.read_bytes() != data or _stamp(path) != mark:
            raise self.conflict('Output changed during write: ' + name)
        self.entries[name] = mark
        if name in self.required:
            self.ready = False
        if name == 'dashboard/index.html':
            self.dashboard_created()

    def verify(self):
        if not self._check(self.entries):
            raise self.conflict('Project changed during scan')

    def finish(self):
        self.verify()
        cache = {'version': VERSION, 'root': self.identity, 'entries': self.entries,
                 'images': self.images, 'ready': self.ready, 'required': sorted(self.required),
                 'projection': self.projection, 'page': self.page}
        cache['checksum'] = _checksum(cache)
        return {'cache': cache, 'reused': self.reused, 'hashed': self.hashed}
