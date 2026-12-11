from pathlib import Path
import json
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
DOCKERFILE = ROOT / 'gpustack/Dockerfile.workbench-v1'
GATE = ROOT / 'gpustack/gate_workbench_equivalence.py'


class ConvergedWorkbenchBuild(unittest.TestCase):
    def setUp(self):
        self.text = DOCKERFILE.read_text(encoding='utf-8')

    def test_single_runtime_starts_from_source_base(self):
        self.assertIn('ARG BASE_IMAGE=sm75-vllm034-source-v1:latest', self.text)
        self.assertIn('FROM ${BASE_IMAGE} AS runtime', self.text)
        self.assertNotIn('dshfix-v1', self.text)
        self.assertNotIn('navfix-v1:latest', self.text)
        self.assertNotIn('RUN --mount', self.text)

    def test_dual_form_entrypoint_is_unchanged(self):
        self.assertIn('ENTRYPOINT ["python3","/opt/vllm-sm75/panel-sidecar.py","python3","/opt/vllm-sm75/runtime-entrypoint.py"]', self.text)
        self.assertIn('COPY docker/helpers/runtime-entrypoint.py', self.text)

    def test_lmcache_058_package_and_connector_are_build_gates(self):
        self.assertIn('install_lmcache_v034.py --install --build-no-gpu', self.text)
        self.assertIn("assert m.version('lmcache') == '0.5.8'", self.text)
        self.assertIn('lmcache.integration.vllm.lmcache_mp_connector', self.text)
        self.assertIn('/usr/local/lib/python3.12/dist-packages/lmcache/integration/vllm/lmcache_mp_connector.py', self.text)

    def test_watcher_is_restored_and_navfix_hashes_are_checked(self):
        self.assertIn('test -f /opt/sm75-workbench/console/plugins/dsh-watcher/lib/client.js', self.text)
        self.assertIn('test -f /opt/harness/node_modules/dsh-watcher/lib/client.js', self.text)
        self.assertIn("Object.hasOwn(d.dependencies||{},'dsh-watcher')", self.text)
        self.assertIn("includes('dsh-watcher')", self.text)
        self.assertIn('id: "sm75-usage"', self.text)
        self.assertIn('useAnchoredMaxHeight', self.text)
        self.assertIn("if grep -q 'useAnchoredPosition'", self.text)
        for marker in ('APP_SHA', 'BRAND_SHA', 'NAV_TEST_SHA', 'HARNESS_TEST_SHA'):
            self.assertIn(marker, self.text)
        self.assertIn('if (!nativeRoutes.has(id)) shell.hidden = false;', self.text)
        self.assertIn('emit("sm75-native-navigate",{page:"harness"})', self.text)

    def test_login_hero_markers_are_build_gates(self):
        for marker in ('SM75 模型工作台', 'GPUStack 模型统一入口', 'DeepSeek Harness 直连',
                       '面板测速与完整雷达', '本地部署 · 数据不出内网', 'login-aside',
                       'mark-transparent.svg', 'linear-gradient(100deg', 'panel/key; echo',
                       'button.primary:disabled'):
            self.assertIn(marker, self.text)

    def test_no_test_environment_is_baked(self):
        for value in ('ENV CUDA_VISIBLE_DEVICES=', 'ENV NVIDIA_VISIBLE_DEVICES=', 'ENV VLLM_TARGET_DEVICE='):
            self.assertNotIn(value, self.text)

    def test_copy_sources_exist(self):
        text = self.text.replace('\\\n', ' ')
        for line in text.splitlines():
            if line.startswith('COPY ') and '--from=' not in line:
                for source in line.split()[1:-1]:
                    self.assertTrue((ROOT / source).exists(), source)

    def test_gate_uses_raw_sha_and_exact_sets_only(self):
        text = GATE.read_text(encoding='utf-8')
        self.assertIn("different = {path for path in all_paths", text)
        self.assertIn('unique = all_paths - (set(source) & set(baseline))', text)
        self.assertIn('unexpected_different = different - allowed', text)
        self.assertIn('unexpected_unique = unique - allowed', text)
        self.assertIn("'normalized_sha_used_for_decision': False", text)
        self.assertNotIn('allowed.startswith', text)
        self.assertNotIn("if '/' in item", text)


if __name__ == '__main__':
    unittest.main()
