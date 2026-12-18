"""Exercise the worker contract without downloading models or requiring a GPU."""
from pathlib import Path
import runpy
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch

bridge = runpy.run_path(str(Path(__file__).parents[1] / 'tools' / 'tts' / 'v5turbo.py'))
text_blocks = bridge['text_blocks']
generate = bridge['generate']


class Samples:
    dtype = 'int16'
    ndim = 1

    def astype(self, target, copy=False):
        assert target == '<i2'
        return self

    def tobytes(self):
        return b'\x01\x10' * 33000


class Worker(unittest.TestCase):
    def test_cpu_fallback_checks_both_counters_before_loading(self):
        import cuda_budget
        mib = 2**20
        with patch.dict(cuda_budget.os.environ, REALVOICE_CPU_START_MIB='8192'):
            cuda_budget.check_cpu_start('cpu', lambda: (8192 * mib, 9600 * mib))
            cuda_budget.check_cpu_start('cuda', lambda: self.fail("not a CPU start"))
            for free in ((8100, 12000), (12000, 2000)):
                with self.assertRaises(MemoryError):
                    cuda_budget.check_cpu_start('cpu', lambda: tuple(x * mib for x in free))
            with self.assertRaises(MemoryError):
                cuda_budget.check_cpu_start('cpu', lambda: None)

    def test_auto_picks_before_loading_and_forced_devices_stay_explicit(self):
        import cuda_budget
        with patch.dict(cuda_budget.os.environ, REALVOICE_CUDA_RESERVE_MIB='1024'):
            with patch.object(cuda_budget, 'physical_free_mib', return_value=4096):
                self.assertEqual(cuda_budget.select_device('auto', 'nano'), 'cuda')
                self.assertEqual(cuda_budget.select_device('auto', 'paraformer'), 'cpu')
            with patch.object(cuda_budget, 'physical_free_mib', side_effect=OSError):
                self.assertEqual(cuda_budget.select_device('auto', 'v5turbo'), 'cpu')
                self.assertEqual(cuda_budget.select_device('cuda', 'v5turbo'), 'cuda')
                self.assertEqual(cuda_budget.select_device('cpu', 'paraformer'), 'cpu')

    def test_cuda_allocator_respects_physical_free_memory_and_reserved_space(self):
        import cuda_budget
        fractions = []
        torch = SimpleNamespace(cuda=SimpleNamespace(
            mem_get_info=lambda: (6910 * 2**20, 8150 * 2**20),
            set_per_process_memory_fraction=fractions.append))
        with patch.dict(cuda_budget.os.environ, REALVOICE_CUDA_RESERVE_MIB='1024'):
            with patch.object(cuda_budget, 'physical_free_mib', return_value=3000):
                cuda_budget.limit_cuda(torch)
            self.assertEqual(fractions, [(3000 - 1024 - 128) / 8150])
            with patch.object(cuda_budget, 'physical_free_mib', return_value=1200):
                with self.assertRaises(MemoryError):
                    cuda_budget.limit_cuda(torch)
            with patch.object(cuda_budget, 'physical_free_mib', side_effect=OSError):
                with self.assertRaises(MemoryError):
                    cuda_budget.limit_cuda(torch)
            self.assertEqual(len(fractions), 1)

    def test_blocks_are_bounded_and_lossless(self):
        for lang, size, text in [
                ('en', 210, 'This is a sentence.\n' * 32),
                ('zh', 84, '纯文本。' * 300),
                ('zh', 84, '段' * 198 + ' \t' + '尾' * 30),
                ('zh', 84, '无' * 1200),
                ('ja', 84, 'あ' * 84),
                ('ko', 84, '')]:
            chunks = list(text_blocks(text, lang))
            self.assertEqual(''.join(chunks), text)
            self.assertTrue(all(0 < len(c) <= size for c in chunks))
        self.assertEqual(next(text_blocks('甲' * 45 + '。' + '乙' * 50, 'zh')), '甲' * 45 + '。')

    def test_stream_and_file_paths(self):
        for live, mode, expected in [(True, 'semantic', 'semantic'), (True, 'sentence', 'normal'),
                                     (False, 'semantic', 'normal')]:
            calls = []

            def chunks(options, name='normal'):
                calls.append(dict(options, name=name))
                yield 48000, Samples()

            pipeline = SimpleNamespace(run=chunks)
            fake_stream = lambda obj, args: chunks(args, 'semantic')
            job = dict(live=live, playback=mode, speed=1.25, language='zh', text='甲' * 96,
                       reference='fixture', prompt='测试', promptLang='zh')
            with patch.dict(sys.modules, numpy=SimpleNamespace(int16='int16')), \
                    patch.dict(generate.__globals__, semantic_stream=fake_stream):
                parts = list(generate(pipeline, job))
                self.assertEqual(''.join(c['text'] for c in calls), job['text'])
                self.assertEqual([len(p) for p in parts], [49152, 16848] * 2)
                self.assertEqual(b''.join(parts), Samples().tobytes() * 2)
                for c in calls:
                    self.assertEqual((c['name'], c['speed_factor'], c['sample_steps']), (expected, 1.25, 4))
                    self.assertEqual(c['text_split_method'], 'cut5' if live else 'cut2')

    def test_wrong_format_and_cancel_close_the_upstream_generator(self):
        closed = []
        for rate in (16000, 48000):
            def stream(opts):
                try:
                    yield rate, Samples()
                    self.fail('a stopped job must not request more samples')
                finally:
                    closed.append(rate)
            job = dict(live=False, speed=1, language='zh', text='甲', reference='fixture', prompt='测试', promptLang='zh')
            with patch.dict(sys.modules, numpy=SimpleNamespace(int16='int16')):
                output = generate(SimpleNamespace(run=stream), job)
                if rate != 48000:
                    with self.assertRaisesRegex(RuntimeError, 'format'):
                        next(output)
                else:
                    next(output)
                    output.close()
        self.assertEqual(closed, [16000, 48000])

    def test_stream_joins_token_deltas_and_closes_decoder(self):
        closed = []

        class Tokens(list):
            device = 'cpu'
            def flatten(self): return self
            def numel(self): return len(self)
            def __getitem__(self, ix): return self

        def decode(*args, **opts):
            self.assertTrue(opts['streaming_mode'])
            try:
                yield None, False
                yield Tokens([1, 2]), False
                yield Tokens([3]), False
                yield None, True
            finally:
                closed.append(1)

        model = SimpleNamespace(infer_panel_naive=decode)
        pipeline = SimpleNamespace(t2s_model=SimpleNamespace(model=model), configs=SimpleNamespace(hz=25, max_sec=30))
        torch = SimpleNamespace(tensor=lambda v, device: v, cat=lambda vs: list(vs[0])+list(vs[1]))
        args = dict(top_k=5, top_p=1, temperature=1)
        with patch.dict(sys.modules, torch=torch):
            def windows():
                return bridge['token_windows'](pipeline, Tokens([9]), None, Tokens([0]), args)
            self.assertEqual(list(windows()), [([1, 2], False), ([1, 2, 3], False), ([1, 2, 3], True)])
            it = windows()
            next(it)
            it.close()
        self.assertEqual(len(closed), 2)


if __name__ == '__main__':
    unittest.main()
