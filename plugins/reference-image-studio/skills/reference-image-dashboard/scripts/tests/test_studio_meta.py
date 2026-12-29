"""Metadata protocol tests, independent of the HTML renderer and CLI."""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'studio_meta.py'
SPEC = importlib.util.spec_from_file_location('studio_meta', SCRIPT)
studio = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(studio)


class StudioMetaTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.path = self.root / '.studio/meta.json'
        self.photo = self.root / '样本.png'
        self.photo.write_bytes(b'first')
        self.items = [{'path': self.photo.name, 'exists': True, 'title': '样本', 'prompt': '不复制'}]
        self.source = {'title': '测试', 'tasks': []}

    def inspect(self):
        return studio.inspect(self.root, self.items, self.source)

    def sync(self, request=None):
        with studio.locked(self.root):
            return studio.sync(self.root, self.items, self.source, request)

    def request(self, state, **fields):
        return {'operation_id': 'edit#1', 'base_revision': state['meta']['revision'],
                'fingerprint': state['fingerprint'], 'categories': ['角色'],
                'changes': [{'path': self.photo.name, 'patch': fields or {'category': '角色'}}]}

    def test_preview_init_noop_and_build_marker(self):
        preview = self.inspect()
        self.assertFalse(preview['initialized'])
        self.assertTrue(preview['needs_sync'])
        self.assertEqual(preview['fingerprint'], self.inspect()['fingerprint'])
        self.assertFalse(self.path.parent.exists())
        with self.assertRaises(studio.Conflict):
            self.sync(self.request(preview))
        self.assertFalse(self.path.exists())
        state = self.sync()
        self.assertTrue(state['initialized'])
        self.assertFalse(state['needs_sync'])
        self.assertTrue(state['needs_build'])
        self.assertEqual(state['meta']['revision'], 0)
        self.assertNotIn('prompt', state['meta']['samples'][0])
        self.assertEqual(state, self.inspect())
        with patch.object(studio, '_atomic', side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.sync(), state)
        page = self.root / 'dashboard/index.html'
        page.parent.mkdir()
        page.write_text('static')
        with studio.locked(self.root):
            studio.mark_built(self.root, state)
        self.assertFalse(self.inspect()['needs_build'])
        page.write_text('older renderer')
        self.assertTrue(self.inspect()['needs_build'])
        page.write_text('static')
        self.source['title'] = 'only original manifest changed'
        self.assertTrue(self.inspect()['needs_build'])
        self.assertFalse(self.inspect()['needs_sync'])
        self.assertEqual(self.sync()['meta'], state['meta'])

    def test_cas_after_preview_adds_new_samples_in_the_same_revision(self):
        original = self.sync()['meta']
        self.items.append({'path': 'new.png', 'exists': False})
        preview = self.inspect()
        self.assertTrue(preview['needs_sync'])
        self.assertEqual(preview['meta']['revision'], original['revision'])
        req = self.request(preview)
        req['changes'][0]['path'] = 'new.png'
        result = self.sync(req)
        self.assertEqual(result['meta']['revision'], original['revision'] + 1)
        self.assertEqual(result['meta']['samples'][1]['category'], '角色')
        self.assertEqual(result['meta']['samples'][1]['sample_id'], preview['meta']['samples'][1]['sample_id'])
        noop = self.request(result)
        noop.update(operation_id='noop', changes=[])
        self.assertEqual(self.sync(noop), result)
        undo = self.request(result, category='')
        undo.update(operation_id='undo', categories=[])
        undo['changes'][0]['path'] = 'new.png'
        self.assertEqual(self.sync(undo)['meta']['categories'], [])

    def test_patch_is_atomic_and_replay_safe(self):
        old = self.sync()
        raw = self.path.read_bytes()
        patch_request = self.request(old, decision='accepted', category='角色', note='复核')
        changed = self.sync(patch_request)
        self.assertEqual(changed['meta']['revision'], 1)
        self.assertEqual(changed['meta']['last_operation_id'], 'edit#1')
        self.assertEqual(changed, self.sync(patch_request))
        self.assertEqual(changed, self.inspect())
        self.assertEqual([p.read_bytes() for p in self.path.parent.glob('backups/*.json')], [raw])
        with self.assertRaises(studio.Conflict):
            self.sync(self.request(changed, decision='rejected'))
        with self.assertRaises(studio.Conflict):
            self.sync(dict(patch_request, operation_id='edit#2'))
        self.assertEqual(changed, self.inspect())

    def test_conflict_on_external_changes_without_revision_bump(self):
        state = self.sync()
        req = self.request(state)
        for mutate, undo in [
            (lambda: self.source.update(title='changed'), lambda: self.source.update(title='测试')),
            (lambda: self.items[0].update(prompt='else'), lambda: self.items[0].update(prompt='不复制')),
            (lambda: self.photo.write_bytes(b'second'), lambda: self.photo.write_bytes(b'first')),
            (lambda: self.path.write_bytes(self.path.read_bytes() + b' '), lambda: None),
        ]:
            mutate()
            with self.assertRaises(studio.Conflict):
                self.sync(req)
            undo()

    def test_legacy_metadata_and_extensions_survive_reconciliation(self):
        self.path.parent.mkdir()
        self.path.write_text(json.dumps({
            'schema_version': 1, 'revision': 3, 'project_id': 'custom', 'categories': [],
            'extension': {'value': 123}, 'samples': [
                {'path': self.photo.name, 'title': '自定义', 'note': '备注', 'category': '',
                 'decision': 'accepted', 'other': True},
                {'path': 'moved.png', 'title': '已移动', 'note': '', 'category': '', 'decision': 'pending'}]
        }), encoding='utf-8')
        preview = self.inspect()
        self.assertTrue(preview['needs_sync'])
        self.assertEqual(preview['meta']['revision'], 3)
        self.assertTrue(any('moved.png' in w for w in preview['warnings']))
        value = self.sync()['meta']
        self.assertEqual(value['revision'], 4)
        self.assertEqual(value['extension'], {'value': 123})
        sample = value['samples'][0]
        self.assertEqual(sample['sample_id'], preview['meta']['samples'][0]['sample_id'])
        self.assertTrue(sample['other'])
        self.assertEqual(sample['decision'], 'accepted')
        self.assertEqual(sample['title'], '自定义')
        self.assertEqual(sample['note'], '备注')
        self.items[0]['exists'] = False
        self.photo.unlink()
        self.assertEqual(self.sync()['meta'], value)
        self.items[0]['exists'] = True
        self.photo.write_bytes(b'new bytes')
        changed = self.sync()
        revised = changed['meta']['samples'][0]
        self.assertEqual(revised['sample_id'], sample['sample_id'])
        self.assertTrue(revised['review_required'])
        self.assertEqual(revised['decision'], 'pending')
        self.assertEqual(revised['content_sha256'], studio.digest(self.photo))
        self.assertNotIn('review_required',
                         self.sync(self.request(changed, decision='rejected'))['meta']['samples'][0])

    def test_invalid_or_inactive_edits_cannot_partially_apply(self):
        state = self.sync()
        raw = self.path.read_bytes()
        one = self.request(state)
        for request in [
            self.request(state, decision='retained'),
            self.request(state, note=None),
            self.request(state, category='unknown'),
            self.request(state, title='change source'),
            dict(one, categories=['角色', '角色']),
            dict(one, categories=['未分类']),
            dict(one, changes=one['changes'] * 2),
            dict(one, changes=one['changes'] + [{'path': 'unknown.jpg', 'patch': {'decision': 'accepted'}}]),
            dict(one, base_revision=False),
            dict(one, extra='not supported'),
        ]:
            with self.subTest(request=request), self.assertRaises(ValueError):
                self.sync(request)
        self.items[0]['archived'] = True
        with self.assertRaises(ValueError):
            self.sync(self.request(self.inspect()))
        self.items.clear()
        with self.assertRaises(ValueError):
            self.sync(self.request(self.inspect()))
        self.assertEqual(self.path.read_bytes(), raw)

    def test_invalid_metadata_and_paths_are_never_repaired_silently(self):
        original = self.sync()['meta']
        for key, value in [('schema_version', 2), ('revision', -1), ('categories', [None]),
                           ('samples', original['samples'] * 2)]:
            self.path.write_text(json.dumps(dict(original, **{key: value})), encoding='utf-8')
            with self.assertRaises(ValueError):
                self.sync()
        more = deepcopy(original)
        more['samples'].append(dict(more['samples'][0], path='other.png'))
        self.path.write_text(json.dumps(more), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'sample_id'):
            self.sync()
        for path in ['../x', './x', '/etc/x', 'C:/x', 'a//x', 'a\\x', '.studio/meta.json', 'dashboard/thumb.jpg']:
            original['samples'][0]['path'] = path
            self.path.write_text(json.dumps(original), encoding='utf-8')
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.sync()

    def test_backup_and_write_failures_keep_original_intact(self):
        state = self.sync()
        raw = self.path.read_bytes()
        replace = os.replace
        for failed in ['backup', 'meta']:
            def fail_if_selected(src, dst):
                if (dst == self.path) == (failed == 'meta'):
                    raise OSError('simulated I/O failure')
                replace(src, dst)
            with patch.object(studio.os, 'replace', side_effect=fail_if_selected), self.assertRaises(OSError):
                self.sync(self.request(state))
            self.assertEqual(self.path.read_bytes(), raw)
            self.assertEqual(self.inspect(), state)

    @unittest.skipIf(os.name == 'nt', 'requires unprivileged symlinks')
    def test_symlink_escape_and_internal_redirect_are_rejected(self):
        (self.root / 'alias').symlink_to(self.root.parent, target_is_directory=True)
        self.items[0]['path'] = 'alias/test.png'
        with self.assertRaises(ValueError):
            self.inspect()
        self.path.parent.mkdir()
        self.path.symlink_to(self.photo)
        with self.assertRaises(ValueError):
            self.sync()
        self.assertEqual(self.photo.read_bytes(), b'first')

    def test_cross_process_lock(self):
        script = """import studio_meta, sys
from pathlib import Path
print('ready', flush=True)
with studio_meta.locked(Path(sys.argv[1])):
    print('acquired')
"""
        with studio.locked(self.root):
            child = subprocess.Popen([sys.executable, '-B', '-c', script, str(self.root)], cwd=SCRIPT.parent,
                                     stdout=subprocess.PIPE, text=True)
            self.addCleanup(child.kill)
            self.assertEqual(child.stdout.readline().strip(), 'ready')
            with self.assertRaises(subprocess.TimeoutExpired):
                child.wait(timeout=0.15)
        out, _ = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0)
        self.assertEqual(out.strip(), 'acquired')

    def test_category_op_rename_delete_and_validation(self):
        (self.root / 'archived.png').write_bytes(b'archived')
        self.items.append({'path': 'archived.png', 'exists': True, 'archived': True, 'title': '归档'})
        state = self.sync()
        seeded = self.sync({
            'operation_id': 'seed',
            'base_revision': state['meta']['revision'],
            'fingerprint': state['fingerprint'],
            'categories': ['角色', '场景'],
            'changes': [{'path': self.photo.name, 'patch': {'category': '角色'}}],
        })
        meta = json.loads(self.path.read_text(encoding='utf-8'))
        for sample in meta['samples']:
            if sample['path'] == 'archived.png':
                sample['category'] = '角色'
        self.path.write_text(json.dumps(meta, ensure_ascii=False), encoding='utf-8')
        seeded = self.inspect()

        renamed = self.sync({
            'operation_id': 'rename-1',
            'base_revision': seeded['meta']['revision'],
            'fingerprint': seeded['fingerprint'],
            'categories': seeded['meta']['categories'],
            'changes': [],
            'category_op': {'type': 'rename', 'from': '角色', 'to': '主角'},
        })
        self.assertEqual(renamed['meta']['categories'], ['主角', '场景'])
        self.assertEqual(
            {s['path']: s['category'] for s in renamed['meta']['samples']},
            {self.photo.name: '主角', 'archived.png': '主角'},
        )

        for bad in [
            {'type': 'rename', 'from': '主角', 'to': '场景'},
            {'type': 'rename', 'from': '主角', 'to': '未分类'},
            {'type': 'rename', 'from': '主角', 'to': '主角'},
            {'type': 'rename', 'from': '不存在', 'to': '新名'},
            {'type': 'delete', 'name': '不存在'},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.sync({
                    'operation_id': 'bad',
                    'base_revision': renamed['meta']['revision'],
                    'fingerprint': renamed['fingerprint'],
                    'categories': renamed['meta']['categories'],
                    'changes': [],
                    'category_op': bad,
                })

        with self.assertRaises(ValueError):
            self.sync({
                'operation_id': 'bad-mixed',
                'base_revision': renamed['meta']['revision'],
                'fingerprint': renamed['fingerprint'],
                'categories': renamed['meta']['categories'],
                'changes': [{'path': self.photo.name, 'patch': {'note': 'x'}}],
                'category_op': {'type': 'delete', 'name': '主角'},
            })

        deleted = self.sync({
            'operation_id': 'delete-1',
            'base_revision': renamed['meta']['revision'],
            'fingerprint': renamed['fingerprint'],
            'categories': renamed['meta']['categories'],
            'changes': [],
            'category_op': {'type': 'delete', 'name': '主角'},
        })
        self.assertEqual(deleted['meta']['categories'], ['场景'])
        self.assertEqual(
            {s['path']: s['category'] for s in deleted['meta']['samples']},
            {self.photo.name: '', 'archived.png': ''},
        )

    def test_subcategories_validation_and_ops(self):
        (self.root / 'other.png').write_bytes(b'other')
        self.items.append({'path': 'other.png', 'exists': True, 'title': '其他'})
        state = self.sync()
        seeded = self.sync({
            'operation_id': 'sub-seed',
            'base_revision': state['meta']['revision'],
            'fingerprint': state['fingerprint'],
            'categories': ['角色', '场景'],
            'subcategories': {'角色': ['服装', '表情']},
            'changes': [
                {'path': self.photo.name, 'patch': {'category': '角色', 'subcategory': '服装'}},
                {'path': 'other.png', 'patch': {'category': '角色', 'subcategory': '表情'}},
            ],
        })
        self.assertEqual(seeded['meta']['subcategories'], {'角色': ['服装', '表情']})
        by_path = {s['path']: s for s in seeded['meta']['samples']}
        self.assertEqual(by_path[self.photo.name]['subcategory'], '服装')
        self.assertEqual(by_path['other.png']['subcategory'], '表情')

        # Invalid subcategories validation
        original = deepcopy(seeded['meta'])
        for bad_meta in [
            dict(original, subcategories={'未知': ['a']}),
            dict(original, subcategories={'角色': ['服装', '服装']}),
            dict(original, subcategories={'角色': ['未分类']}),
            dict(original, subcategories={'角色': ['']}),
            dict(original, subcategories=['not-a-dict']),
        ]:
            self.path.write_text(json.dumps(bad_meta, ensure_ascii=False), encoding='utf-8')
            with self.subTest(bad_meta=bad_meta), self.assertRaises(ValueError):
                self.sync()
        # Orphan sample subcategory
        orphan = deepcopy(original)
        orphan['samples'][0]['subcategory'] = '不存在'
        self.path.write_text(json.dumps(orphan, ensure_ascii=False), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Unknown sample subcategory'):
            self.sync()
        # Restore valid meta
        self.path.write_text(json.dumps(original, ensure_ascii=False), encoding='utf-8')
        seeded = self.inspect()

        # rename_sub
        renamed_sub = self.sync({
            'operation_id': 'sub-rename',
            'base_revision': seeded['meta']['revision'],
            'fingerprint': seeded['fingerprint'],
            'changes': [],
            'category_op': {'type': 'rename_sub', 'category': '角色', 'from': '服装', 'to': '常服'},
        })
        self.assertEqual(renamed_sub['meta']['subcategories'], {'角色': ['常服', '表情']})
        self.assertEqual(
            {s['path']: s.get('subcategory') for s in renamed_sub['meta']['samples']},
            {self.photo.name: '常服', 'other.png': '表情'},
        )

        # delete_sub
        deleted_sub = self.sync({
            'operation_id': 'sub-delete',
            'base_revision': renamed_sub['meta']['revision'],
            'fingerprint': renamed_sub['fingerprint'],
            'changes': [],
            'category_op': {'type': 'delete_sub', 'category': '角色', 'name': '常服'},
        })
        self.assertEqual(deleted_sub['meta']['subcategories'], {'角色': ['表情']})
        by_path = {s['path']: s for s in deleted_sub['meta']['samples']}
        self.assertNotIn('subcategory', by_path[self.photo.name])
        self.assertEqual(by_path['other.png']['subcategory'], '表情')

        # parent rename cascades to subcategories key
        parent_renamed = self.sync({
            'operation_id': 'parent-rename',
            'base_revision': deleted_sub['meta']['revision'],
            'fingerprint': deleted_sub['fingerprint'],
            'changes': [],
            'category_op': {'type': 'rename', 'from': '角色', 'to': '主角'},
        })
        self.assertEqual(parent_renamed['meta']['subcategories'], {'主角': ['表情']})
        by_path = {s['path']: s for s in parent_renamed['meta']['samples']}
        self.assertEqual(by_path['other.png']['category'], '主角')
        self.assertEqual(by_path['other.png']['subcategory'], '表情')

        # changing sample category clears subcategory when not provided
        changed_cat = self.sync({
            'operation_id': 'change-cat',
            'base_revision': parent_renamed['meta']['revision'],
            'fingerprint': parent_renamed['fingerprint'],
            'changes': [{'path': 'other.png', 'patch': {'category': '场景'}}],
        })
        by_path = {s['path']: s for s in changed_cat['meta']['samples']}
        self.assertEqual(by_path['other.png']['category'], '场景')
        self.assertNotIn('subcategory', by_path['other.png'])

        # parent delete cascades to subcategories dict and sample subcategory
        parent_deleted = self.sync({
            'operation_id': 'parent-delete',
            'base_revision': changed_cat['meta']['revision'],
            'fingerprint': changed_cat['fingerprint'],
            'changes': [],
            'category_op': {'type': 'delete', 'name': '主角'},
        })
        self.assertEqual(parent_deleted['meta']['subcategories'], {})
        by_path = {s['path']: s for s in parent_deleted['meta']['samples']}
        self.assertEqual(by_path[self.photo.name]['category'], '')
        self.assertNotIn('subcategory', by_path[self.photo.name])

    def test_category_op_reorder_and_reorder_sub(self):
        state = self.sync()
        seeded = self.sync({
            'operation_id': 'seed-reorder',
            'base_revision': state['meta']['revision'],
            'fingerprint': state['fingerprint'],
            'categories': ['角色', '场景', '道具'],
            'subcategories': {'角色': ['常服', '变身', '礼服']},
            'changes': [],
        })

        reordered = self.sync({
            'operation_id': 'reorder-cats',
            'base_revision': seeded['meta']['revision'],
            'fingerprint': seeded['fingerprint'],
            'changes': [],
            'category_op': {'type': 'reorder', 'order': ['道具', '角色', '场景']},
        })
        self.assertEqual(reordered['meta']['categories'], ['道具', '角色', '场景'])

        # no-op reorder does not increment revision
        noop = self.sync({
            'operation_id': 'reorder-noop',
            'base_revision': reordered['meta']['revision'],
            'fingerprint': reordered['fingerprint'],
            'changes': [],
            'category_op': {'type': 'reorder', 'order': ['道具', '角色', '场景']},
        })
        self.assertEqual(noop['meta']['revision'], reordered['meta']['revision'])

        # invalid permutations rejected
        for bad in [
            {'type': 'reorder', 'order': ['道具', '角色']},
            {'type': 'reorder', 'order': ['道具', '道具', '场景']},
            {'type': 'reorder', 'order': ['道具', '未知', '场景']},
            {'type': 'reorder', 'order': ['道具', '角色', '场景'], 'extra': 1},
            {'type': 'reorder_sub', 'category': '未知', 'order': ['常服']},
            {'type': 'reorder_sub', 'category': '角色', 'order': ['常服', '变身']},
            {'type': 'reorder_sub', 'category': '角色', 'order': ['常服', '常服', '礼服']},
            {'type': 'reorder_sub', 'category': '角色', 'order': ['常服', '变身', '未知']},
        ]:
            with self.assertRaises(ValueError):
                self.sync({
                    'operation_id': 'bad-reorder-' + str(hash(str(bad))),
                    'base_revision': reordered['meta']['revision'],
                    'fingerprint': reordered['fingerprint'],
                    'changes': [],
                    'category_op': bad,
                })

        reordered_sub = self.sync({
            'operation_id': 'reorder-subs',
            'base_revision': reordered['meta']['revision'],
            'fingerprint': reordered['fingerprint'],
            'changes': [],
            'category_op': {
                'type': 'reorder_sub',
                'category': '角色',
                'order': ['礼服', '常服', '变身'],
            },
        })
        self.assertEqual(reordered_sub['meta']['subcategories']['角色'], ['礼服', '常服', '变身'])


if __name__ == '__main__':
    unittest.main()
