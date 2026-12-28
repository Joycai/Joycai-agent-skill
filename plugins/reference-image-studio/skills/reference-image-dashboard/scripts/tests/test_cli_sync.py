"""Black-box coverage of the same isolated Python CLI used by the Next.js service."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CLI = Path(__file__).resolve().parents[1] / 'dashboard.py'
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082')


class SyncCliTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.name = 'edits/结果 #1.png'
        self.registry = self.root / '.studio/project.json'
        self.registry.parent.mkdir()
        self.meta = self.root / '.studio/meta.json'
        self.html = self.root / 'dashboard/index.html'
        self.registry.write_text(json.dumps({
            'schema_version': 1, 'title': '试作', 'tasks': ['edits/task.json'],
            'scan_roots': ['.', 'edits'], 'references': [], 'retained': [],
        }), encoding='utf-8')
        (self.root / 'edits').mkdir()
        (self.root / self.name).write_bytes(PNG)
        (self.root / 'edits/prompt.txt').write_text('雪山', encoding='utf-8')
        (self.root / 'edits/task.json').write_text(json.dumps({
            'id': 't', 'title': '测试历史任务', 'kind': 'generate', 'status': 'completed',
            'steps': [{'id': 'v1', 'version': 'v1', 'status': 'completed', 'model': 'A',
                       'prompt': {'path': 'edits/prompt.txt'},
                       'outputs': [{'id': 'o', 'path': './' + self.name}]},
                      {'id': 'v2', 'version': 'v2', 'status': 'completed',
                       'inputs': [{'path': self.name, 'role': '参考图', 'sent': True}]}]
        }), encoding='utf-8')

    def cli(self, command, request=None, expected=0, fingerprint=None):
        argv = [sys.executable, '-I', '-B', str(CLI), command, str(self.root), '--json']
        if fingerprint is not None:
            argv.extend(['--expected-fingerprint', fingerprint])
        if request is not None:
            argv.append('--stdin-json')
        result = subprocess.run(argv, cwd=self.root, input=json.dumps(request).encode(),
                                capture_output=True, timeout=20)
        if expected is None:
            return result
        self.assertEqual(expected, result.returncode, result.stderr)
        if expected:
            self.assertFalse(result.stdout)
            self.assertTrue(result.stderr)
            return
        self.assertFalse(result.stderr)
        return json.loads(result.stdout)

    def operation(self, state, op='edit'):
        return {'operation_id': op, 'fingerprint': state['fingerprint'],
                'base_revision': state['meta']['revision'], 'categories': ['背景'],
                'changes': [{'path': self.name, 'patch': {
                    'category': '背景', 'decision': 'accepted', 'note': '</script>高山'}}]}

    def test_legacy_inspection_has_no_side_effects_and_preserves_all_roles(self):
        for directory in ['training/set', 'dashboard/thumbnails', '.studio/private']:
            folder = self.root / directory
            folder.mkdir(parents=True)
            (folder / 'hidden.png').write_bytes(PNG)
        (self.root / 'studio_meta.py').write_text('raise SystemExit(42)', encoding='utf-8')
        before = set(self.root.rglob('*'))
        state = self.cli('inspect')
        self.assertFalse(state['initialized'])
        self.assertTrue(state['needs_sync'])
        self.assertEqual(len(state['inventory']), 1)
        item = state['inventory'][0]
        self.assertEqual(item['path'], self.name)
        self.assertEqual(item['prompt'], '雪山')
        self.assertEqual([link['kind'] for link in item['links']], ['output', 'input'])
        self.assertEqual(self.cli('check')['fingerprint'], state['fingerprint'])
        self.assertEqual(set(self.root.rglob('*')), before)

    def test_stale_initialize_and_build_do_not_write_project_data(self):
        preview = self.cli('inspect')
        (self.root / 'edits/prompt.txt').write_text('changed', encoding='utf-8')
        self.cli('meta-init', expected=3, fingerprint=preview['fingerprint'])
        self.assertFalse(self.meta.exists())
        self.assertFalse(self.html.parent.exists())
        current = self.cli('inspect')
        initialized = self.cli('meta-init', fingerprint=current['fingerprint'])
        built = self.cli('build', fingerprint=initialized['fingerprint'])
        (self.root / 'added.png').write_bytes(PNG)
        before = {p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        self.cli('build', expected=3, fingerprint=built['fingerprint'])
        self.assertEqual({p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}, before)
        self.cli('inspect', expected=2, fingerprint=built['fingerprint'])
        self.cli('meta-apply', self.operation(built), expected=2, fingerprint=built['fingerprint'])

    def test_patch_publish_and_import_new_image(self):
        registry = self.registry.read_bytes()
        state = self.cli('meta-init')
        self.assertFalse(self.html.exists())
        self.assertFalse(state['needs_sync'])
        self.assertTrue(state['needs_build'])
        self.assertEqual(self.cli('meta-init'), state)
        request = self.operation(state)
        saved = self.cli('meta-apply', request)
        self.assertEqual(self.cli('meta-apply', request), saved)
        self.assertTrue(saved['needs_build'])
        self.assertFalse(self.html.exists())
        built = self.cli('build')
        self.assertFalse(built['needs_build'])
        self.assertEqual(self.cli('inspect'), built)
        self.assertEqual(self.cli('build'), built)
        self.assertEqual(self.registry.read_bytes(), registry)
        self.assertEqual((self.root / self.name).read_bytes(), PNG)
        html = self.html.read_text(encoding='utf-8')
        self.assertIn('\\u003c/script\\u003e高山', html)
        self.assertNotIn('</script>高山', html)
        self.assertEqual(json.loads(self.meta.read_bytes()), built['meta'])
        (self.root / 'added.png').write_bytes(PNG)
        self.assertTrue(self.cli('inspect')['needs_sync'])
        rebuilt = self.cli('build')
        self.assertEqual(len(rebuilt['meta']['samples']), 2)
        self.assertEqual(rebuilt['meta']['samples'][0], saved['meta']['samples'][0])
        self.assertEqual(rebuilt['meta']['revision'], saved['meta']['revision'] + 1)

    def test_archive_and_restore_preserve_annotations_and_publish_latest_state(self):
        state = self.cli('meta-init')
        saved = self.cli('meta-apply', self.operation(state))
        for action in ('archive', 'restore'):
            subprocess.run([sys.executable, '-B', str(CLI.with_name('lifecycle.py')), action,
                            str(self.root), '--path', self.name, '--reason', 'test'],
                           capture_output=True, timeout=20, check=True)
            current = self.cli('inspect')
            self.assertEqual(current['meta'], saved['meta'])
            self.assertFalse(current['needs_build'])
            self.assertEqual(current['inventory'][0]['archived'], action == 'archive')
            if action == 'archive':
                self.cli('meta-apply', self.operation(current, 'blocked'), expected=1)

    def test_concurrent_operations_have_one_winner(self):
        state = self.cli('meta-init')
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.cli, 'meta-apply', self.operation(state, op), None)
                       for op in ['first', 'second']]
        results = [future.result() for future in futures]
        self.assertEqual([0, 3], sorted(r.returncode for r in results))
        self.assertEqual(self.cli('inspect')['meta']['revision'], state['meta']['revision'] + 1)

    def test_external_prompt_and_legacy_categories_invalidate_edits(self):
        state = self.cli('build')
        meta = self.meta.read_bytes()
        (self.root / 'edits/prompt.txt').write_text('改变', encoding='utf-8')
        self.cli('meta-apply', self.operation(state), expected=3)
        changed = self.cli('inspect')
        self.assertTrue(changed['needs_build'])
        self.assertFalse(changed['needs_sync'])
        categories = self.root / '.studio/categories.json'
        content = json.dumps({'version': 1, 'groups': {'旧分类': []},
                              'assignments': {self.name: ['旧分类', '']}}).encode()
        categories.write_bytes(content)
        self.cli('meta-apply', self.operation(changed), expected=3)
        self.assertEqual(self.meta.read_bytes(), meta)
        self.cli('build')
        self.assertEqual(categories.read_bytes(), content)

    def test_reject_output_links_and_invalid_metadata_without_overwrite(self):
        self.cli('build')
        before = self.html.read_bytes()
        self.meta.write_text('{"schema_version": 9}', encoding='utf-8')
        self.cli('build', expected=1)
        self.assertEqual(self.html.read_bytes(), before)
        self.meta.unlink()
        self.html.unlink()
        self.html.symlink_to(self.root / self.name)
        self.cli('build', expected=1)
        self.assertEqual((self.root / self.name).read_bytes(), PNG)


if __name__ == '__main__':
    unittest.main()
