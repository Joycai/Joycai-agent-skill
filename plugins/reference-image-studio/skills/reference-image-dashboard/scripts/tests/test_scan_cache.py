"""Exercise the optional Framebase scan bridge via the isolated Skill CLI."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

CLI = Path(__file__).resolve().parents[1] / 'dashboard.py'
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082')


class ScanCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.project = self.root / '.studio/project.json'
        self.project.parent.mkdir()
        self.images = self.root / 'inputs'
        self.images.mkdir()
        self.a = self.images / 'A.png'
        self.b = self.images / '图片.png'
        self.a.write_bytes(PNG)
        self.b.write_bytes(PNG + b'2')
        self.config = {'schema_version': 1, 'title': 'private text', 'scan_roots': ['inputs']}
        self.save()
        self.cache = None

    def save(self):
        self.project.write_text(json.dumps(self.config), encoding='utf-8')

    def cli(self, command='inspect', *, expected=0, cached=True, fingerprint=None, **body):
        argv = [sys.executable, '-I', '-B', str(CLI), command, str(self.root), '--json']
        if fingerprint is not None:
            argv.extend(['--expected-fingerprint', fingerprint])
        if cached:
            argv.append('--scan-json')
        result = subprocess.run(argv, cwd=self.root, input=json.dumps(
            {'cache': self.cache, **body}).encode(), capture_output=True, timeout=20)
        self.assertEqual(expected, result.returncode, result.stderr)
        if not expected:
            state = json.loads(result.stdout)
            if cached and 'scan' in state:
                self.cache = state['scan']['cache']
            return state
        self.assertFalse(result.stdout)

    def quick(self, **options):
        self.assertEqual(self.cli(quick=True, **options), {'unchanged': True})

    def check(self, state, hashed, reused):
        scan = state.pop('scan')
        self.assertEqual((scan['hashed'], scan['reused']), (hashed, reused))
        self.assertNotIn('private text', json.dumps(scan))
        self.assertEqual(state, self.cli(cached=False))
        self.quick()

    def test_writes_publish_reusable_signatures_and_enforce_cas(self):
        self.config['scan_roots'] = ['.', 'inputs']
        self.save()
        initial = self.cli()
        self.assertEqual(initial['scan']['hashed'], 2)
        self.assertFalse((self.project.parent / 'meta.json').exists())
        self.quick()
        self.check(self.cli('meta-init'), 0, 2)
        built = self.cli('build')
        self.check(built, 0, 2)
        mutation = {'operation_id': 'edit', 'base_revision': built['meta']['revision'],
                    'fingerprint': built['fingerprint'],
                    'changes': [{'path': 'inputs/A.png', 'patch': {'decision': 'accepted'}}]}
        saved = self.cli('meta-apply', mutation=mutation)
        self.check(saved, 0, 2)
        self.check(self.cli('build'), 0, 2)
        old = self.a.stat()
        self.a.write_bytes(PNG[:-1] + b'!')
        os.utime(self.a, ns=(old.st_atime_ns, old.st_mtime_ns))
        self.cli('meta-apply', mutation=dict(mutation, operation_id='stale',
                                            base_revision=saved['meta']['revision'],
                                            fingerprint=saved['fingerprint']), expected=3)
        current = self.cli(quick=True)
        self.assertTrue(current['meta']['samples'][0]['review_required'])
        self.check(current, 1, 1)

    def test_content_changes_and_scoped_reads(self):
        self.cli('meta-init')
        self.b.write_bytes(PNG + b'changed')
        self.quick(scope=['inputs/A.png'])
        self.check(self.cli(quick=True, scope=['inputs/图片.png']), 1, 1)
        candidate = self.images / 'nested'
        candidate.mkdir()
        (candidate / 'new.png').write_bytes(PNG)
        updated = self.cli(quick=True, scope=['inputs/A.png'])
        self.assertEqual(len(updated['inventory']), 3)
        self.check(updated, 1, 2)
        (candidate / 'new.png').unlink()
        self.check(self.cli(quick=True), 0, 2)
        self.cache['images']['inputs/A.png'][0] = '0' * 64
        self.check(self.cli(quick=True), 2, 0)

    def test_v1_scan_migration_reuses_hashes_but_not_a_render_baseline(self):
        from hashlib import sha256
        self.cli('build')
        for key in ('page', 'projection', 'checksum'):
            del self.cache[key]
        self.cache['version'] = 1
        self.cache['checksum'] = sha256(json.dumps(
            self.cache, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        self.check(self.cli(quick=True), 0, 2)
        self.assertEqual(self.cache['version'], 2)
        self.assertIsNone(self.cache['page'])

    def edit(self, current, note, **options):
        mutation = {'operation_id': 'op-' + str(current['meta']['revision']),
                    'base_revision': current['meta']['revision'],
                    'fingerprint': current['fingerprint'],
                    'changes': [{'path': 'inputs/A.png', 'patch': {
                        'note': note, 'decision': 'accepted'}}]}
        return self.cli('meta-apply', quick=True, mutation=mutation, **options)

    def publish(self, state, **options):
        return self.cli('build', quick=True, fingerprint=state['fingerprint'], **options)

    def test_incremental_publication_preserves_static_data_and_refreshes_warnings(self):
        page = self.root / 'dashboard/index.html'
        self.config['title'] = '中文 🏔️ private text "warnings": [], "meta": {}'
        self.save()
        self.cli('meta-init')
        self.a.write_bytes(PNG + b'changed')
        built = self.publish(self.cli('meta-init'))
        old = page.read_bytes()
        self.assertIn('Content changed', str(old))
        first = self.edit(built, 'never persist note')
        self.assertTrue(first['patched'])
        self.assertNotIn('never persist note', json.dumps(self.cache))
        self.assertEqual(first['warnings'], [])
        saved = self.edit(first, '</script>雪山 & 海')
        self.assertTrue(saved['patched'])
        self.assertEqual(page.read_bytes(), old)
        self.publish(first, expected=3)
        self.assertEqual(page.read_bytes(), old)
        result = self.publish(saved)
        self.assertTrue(result['incremental'])
        self.assertEqual(result['fingerprint'], saved['fingerprint'])
        self.assertEqual(result['scan']['hashed'], 0)
        self.assertNotIn('private text', json.dumps(self.cache))
        self.quick()
        self.assertFalse(self.cli(cached=False)['needs_build'])
        incremental = page.read_bytes()
        self.assertNotIn(b'Content changed', incremental)
        self.assertNotIn('</script>雪山'.encode(), incremental)
        self.assertIn(r'\u003c/script\u003e雪山 \u0026 海'.encode(), incremental)
        self.cli('build', cached=False)
        self.assertEqual(page.read_bytes(), incremental)

    def test_untrusted_html_and_marker_or_changed_source_force_full_build(self):
        from hashlib import sha256
        page = self.root / 'dashboard/index.html'
        marker = self.project.parent / 'dashboard-build.json'
        state = self.cli('build')
        page.write_bytes(b'<script>untrusted()</script>' + page.read_bytes())
        forged = json.loads(marker.read_bytes())
        forged['html_sha256'] = sha256(page.read_bytes()).hexdigest()
        marker.write_text(json.dumps(forged), encoding='utf-8')
        changed = self.edit(self.cli(), 'sample')
        result = self.publish(changed)
        self.assertFalse(result.get('incremental'))
        self.assertNotIn(b'untrusted()', page.read_bytes())
        changed = self.edit(result, 'update')
        old = page.read_bytes()
        self.b.write_bytes(PNG + b'changed')
        self.publish(changed, expected=3)
        self.assertEqual(old, page.read_bytes())
        result = self.publish(self.cli('meta-init'))
        self.assertFalse(result.get('incremental'))
        self.assertEqual(result['scan']['hashed'], 0)
        self.assertFalse(self.cli(cached=False)['needs_build'])

    def test_quick_patch_revalidates_target_status_and_invalid_patch(self):
        self.config['archives'] = [{'path': 'inputs/A.png', 'reason': 'bad', 'archived': True}]
        self.save()
        state = self.cli('build')
        self.edit(state, 'archived', expected=1)
        self.config['archives'] = []
        self.save()
        self.edit(state, 'stale source', expected=3)
        self.a.unlink()
        state = self.cli('meta-init')
        self.edit(state, 'unlinked', expected=1)
        self.a.write_bytes(PNG)
        state = self.cli('meta-init')
        self.edit(state, 42, expected=1)
        self.assertEqual(self.cli()['meta'], state['meta'])

    def test_background_prepare_does_not_block_edit_or_publish_stale_page(self):
        def module(name):
            spec = importlib.util.spec_from_file_location(name, CLI.with_name(name + '.py'))
            result = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(result)
            return result

        dashboard = module('dashboard')
        bridge = module('scan_cache')
        page = self.root / 'dashboard/index.html'
        current = self.cli('build')
        original = page.read_bytes()
        for quick in (False, True):
            state = self.edit(current, 'in progress')
            scan = bridge.Scan(self.root, self.cache, dashboard.studio_meta.Conflict)
            token = dashboard.studio_meta.scanner.set(scan)
            render = dashboard._render

            def concurrent_edit(*args, **kwargs):
                nonlocal current
                data = render(*args, **kwargs)
                current = self.edit(state, 'saved during render')
                return data
            try:
                with patch.object(dashboard, '_render', concurrent_edit):
                    with self.assertRaises(dashboard.studio_meta.Conflict):
                        dashboard.build(self.root, as_json=True, quick=quick,
                                        expected_fingerprint=state['fingerprint'])
            finally:
                dashboard.studio_meta.scanner.reset(token)
            self.assertEqual(page.read_bytes(), original)
            self.assertEqual(self.cli(cached=False)['meta'], current['meta'])
        self.assertTrue(self.publish(current)['incremental'])
        self.assertIn(b'saved during render', page.read_bytes())

    def test_implicit_tasks_documents_missing_inputs_and_control_files(self):
        task = self.root / 'tasks/new/task.json'
        task.parent.mkdir(parents=True)
        self.cli('build')
        self.quick()
        task.write_text(json.dumps({
            'id': 't', 'title': 'private task', 'kind': 'generate', 'status': 'completed',
            'steps': [{'id': 's', 'version': '1', 'status': 'completed',
                       'outputs': [{'id': 'o', 'path': 'other.png'}],
                       'prompt': {'path': 'prompt.txt'}}]}), encoding='utf-8')
        self.check(self.cli(quick=True), 0, 2)
        prompt = self.root / 'prompt.txt'
        prompt.write_text('never persist this', encoding='utf-8')
        state = self.cli(quick=True)
        self.assertNotIn('never persist this', json.dumps(self.cache))
        self.assertNotIn('private task', json.dumps(self.cache))
        self.check(state, 0, 2)
        (self.root / 'other.png').write_bytes(PNG)
        self.check(self.cli(quick=True), 1, 2)
        prompt.write_text('changed', encoding='utf-8')
        self.check(self.cli(quick=True, scope=['inputs/A.png']), 0, 3)
        markdown = self.root / 'references/sub/doc.md'
        markdown.parent.mkdir(parents=True)
        markdown.write_text('doc', encoding='utf-8')
        self.check(self.cli(quick=True), 0, 3)
        markdown.write_text('edited', encoding='utf-8')
        self.check(self.cli(quick=True), 0, 3)
        for name in ['.studio/meta.json', '.studio/categories.json', '.studio/dashboard-build.json',
                     'dashboard/index.html', '.studio/project.json', 'tasks/new/task.json']:
            with self.subTest(path=name):
                path = self.root / name
                path.write_bytes(path.read_bytes() + b' ')
                self.check(self.cli(quick=True), 0, 3)

    def test_retained_copy_is_checked_even_for_other_scopes(self):
        self.config.update(tasks=['custom.json'], retained=[{
            'id': 'r', 'title': 'copy', 'path': 'retained.png', 'scope': 'studio',
            'status': 'retained', 'confirmation': 'yes',
            'origin': {'task': 't', 'step': 's', 'output': 'o'}}])
        self.save()
        (self.root / 'custom.json').write_text(json.dumps({
            'id': 't', 'title': 'task', 'kind': 'generate', 'status': 'completed',
            'steps': [{'id': 's', 'version': '1', 'status': 'completed',
                       'outputs': [{'id': 'o', 'path': 'inputs/A.png'}]}]}), encoding='utf-8')
        retained = self.root / 'retained.png'
        retained.write_bytes(PNG)
        self.check(self.cli('meta-init'), 3, 0)
        self.check(self.cli(), 0, 3)
        retained.write_bytes(PNG + b'2')
        self.cli(quick=True, scope=['inputs/图片.png'], expected=1)

    def test_large_project_build_reuses_thumbnails_without_spawning_per_image(self):
        from hashlib import sha256
        thumbnails = self.root / 'dashboard/thumbnails'
        thumbnails.mkdir(parents=True)
        name = sha256(PNG).hexdigest() + '.jpg'
        (thumbnails / name).write_bytes(b'existing')
        for number in range(101):
            (self.images / f'new-{number}.png').write_bytes(PNG + str(number).encode() + b'!')
        state = self.cli('build')
        self.assertEqual(list(thumbnails.iterdir()), [thumbnails / name])
        html = (self.root / 'dashboard/index.html').read_text(encoding='utf-8')
        self.assertIn('thumbnails/' + name, html)
        self.assertIn('"thumb": "../inputs/new-100.png"', html)
        self.check(state, 103, 0)

    def test_unstable_image_is_not_cached(self):
        spec = importlib.util.spec_from_file_location('scan_cache', CLI.with_name('scan_cache.py'))
        bridge = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bridge)
        scan = bridge.Scan(self.root, None, RuntimeError)
        scan.begin()
        scan.resolve(self.a)

        def replace_during_read(path):
            path.write_bytes(b'changed')
            return 'a' * 64

        with self.assertRaisesRegex(RuntimeError, 'Image changed'):
            scan.image(self.a, replace_during_read, lambda _: None)
        self.assertFalse(scan.images)

    @unittest.skipIf(os.name == 'nt', 'unprivileged symlinks required')
    def test_escape_rechecked_with_warm_cache(self):
        self.cli('build')
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        (Path(temporary.name) / 'A.png').write_bytes(PNG)
        self.images.rename(self.root / 'other')
        self.images.symlink_to(temporary.name, target_is_directory=True)
        self.cli(quick=True, expected=1)
        self.images.unlink()
        (self.root / 'other').rename(self.images)
        page = self.root / 'dashboard/index.html'
        page.unlink()
        page.symlink_to(self.a)
        self.cli('build', expected=1)
        self.assertEqual(self.a.read_bytes(), PNG)


if __name__ == '__main__':
    unittest.main()
