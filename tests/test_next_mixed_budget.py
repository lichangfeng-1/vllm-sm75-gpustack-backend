# SPDX-License-Identifier: Apache-2.0
# SM75Scheduler 混合预算单测(0.34 重适配・Task 2.3)。
# 假基类 Parent 模拟 0.34 AsyncScheduler:三队列 waiting+kv_holding_waiting+async_kv_waiting
# (0.30 的 skipped_waiting 已拆),get_request_counts 与 pristine scheduler.py:3050-3056 逐字同。
import importlib.util,os,sys,types,unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch

class Parent:
    def __init__(self,family='qwen4_exp_text',tp=8):
        self.vllm_config=NS(model_config=NS(hf_text_config=NS(model_type=family)),parallel_config=NS(tensor_parallel_size=tp))
        self.max_num_scheduled_tokens=4096;self.running=[]
        self.waiting=[];self.kv_holding_waiting=[];self.async_kv_waiting=[]
        self.scheduler_config=NS(max_num_seqs=4);self.num_spec_tokens=3
    def get_request_counts(self):
        return len(self.running),(len(self.waiting)+len(self.kv_holding_waiting)+len(self.async_kv_waiting))
    def schedule(self,throttle_prefills=False):
        if getattr(self,'fail',False):raise RuntimeError('Parent failure')
        return self.max_num_scheduled_tokens,throttle_prefills

module=types.ModuleType('vllm.v1.core.sched.async_scheduler');module.AsyncScheduler=Parent
with patch.dict(sys.modules,{'vllm.v1.core.sched.async_scheduler':module}):
    spec=importlib.util.spec_from_file_location('candidate',Path(__file__).resolve().parents[1]/'vllm/v1/core/sched/scheduler_sm75.py')
    candidate=importlib.util.module_from_spec(spec);spec.loader.exec_module(candidate)

class BudgetTests(unittest.TestCase):
    def create(self,**kw):
        with patch.dict(os.environ,{'VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET':'1024'}):return candidate.SM75Scheduler(**kw)
    def test_single_prefill_keeps_full_budget(self):
        s=self.create();s.running=[NS(is_prefill_chunk=True)]
        self.assertEqual(s.schedule(),(4096,False))
    def test_pure_decode_keeps_full_budget(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False)]*4
        self.assertEqual(s.schedule(),(4096,False))
    def test_mixed_caps_and_restores(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False),NS(is_prefill_chunk=True)]
        self.assertEqual(s.schedule(throttle_prefills=True),(1024,True))
        self.assertEqual(s.max_num_scheduled_tokens,4096)
    def test_waiting_prompt_caps(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False)];s.waiting=[object()]
        self.assertEqual(s.schedule()[0],1024)
    def test_parent_exception_restores(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False),NS(is_prefill_chunk=True)];s.fail=True
        with self.assertRaises(RuntimeError):s.schedule()
        self.assertEqual(s.max_num_scheduled_tokens,4096)
    def test_other_model_does_not_change(self):
        s=self.create(family='qwen3_8');s.running=[NS(is_prefill_chunk=False),NS(is_prefill_chunk=True)]
        self.assertEqual(s.schedule()[0],4096)
    def test_other_tp_does_not_change(self):
        s=self.create(tp=4);s.running=[NS(is_prefill_chunk=False),NS(is_prefill_chunk=True)]
        self.assertEqual(s.schedule()[0],4096)
    def test_speculation_toggle_still_works(self):
        s=self.create();self.assertEqual(s.num_spec_tokens,3)
        s.set_spec_decode_enabled(False);self.assertEqual(s.num_spec_tokens,0)
        s.set_spec_decode_enabled(True);self.assertEqual(s.num_spec_tokens,3)

class N2ThreeQueueTests(unittest.TestCase):
    """Task 2.3 N2:0.34 三队列并集语义等价＋shortcut 负控(改实参不改声明)。"""
    def create(self):
        with patch.dict(os.environ,{'VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET':'1024'}):return candidate.SM75Scheduler()
    def test_kv_holding_only_caps(self):
        # 仅 kv_holding_waiting 非空(waiting/async_kv 空):旧 skipped_waiting 语义 mixed=True ⇒ 须帽
        s=self.create();s.running=[NS(is_prefill_chunk=False)];s.kv_holding_waiting=[object()]
        self.assertEqual(s.schedule()[0],1024)
    def test_async_kv_only_caps(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False)];s.async_kv_waiting=[object()]
        self.assertEqual(s.schedule()[0],1024)
    def test_all_queues_empty_keeps_full(self):
        s=self.create();s.running=[NS(is_prefill_chunk=False)]
        self.assertEqual(s.schedule()[0],4096)
    def test_negative_control_waiting_only_undercovers(self):
        # 负控:把 get_request_counts 实参改成只数 waiting(shortcut),声明不动;
        # 仅 kv_holding 非空态 ⇒ counts[1]=0 ⇒ mixed=False 不帽(4096),与正确三队列(1024)相反⇒证判别力非恒真。
        s=self.create();s.running=[NS(is_prefill_chunk=False)];s.kv_holding_waiting=[object()]
        s.get_request_counts=lambda: (len(s.running),len(s.waiting))
        self.assertEqual(s.schedule()[0],4096)

class SetterCouplingTests(unittest.TestCase):
    """num_spec_tokens 父类赋值必走 setter;改赋值形(plain 属性)即红。"""
    def create(self):
        with patch.dict(os.environ,{'VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET':'1024'}):return candidate.SM75Scheduler()
    def test_property_intact_and_setter_stores_raw(self):
        prop=vars(candidate.SM75Scheduler).get('num_spec_tokens')
        self.assertIsInstance(prop,property);self.assertIsNotNone(prop.fset)
        s=self.create()
        self.assertEqual(s._num_spec_tokens,3)  # 父类 self.num_spec_tokens=3 走 setter 存原值
        self.assertEqual(s.num_spec_tokens,3)
        s.set_spec_decode_enabled(False)
        self.assertEqual(s.num_spec_tokens,0)   # 关态 gate 0
        self.assertEqual(s._num_spec_tokens,3)  # 原值不被 gate 污染
    def test_negative_control_plain_attr_breaks_gate(self):
        # 负控:num_spec_tokens 改 plain 类属性(覆盖 property),关态 gate 失效仍读 3,与正确 property(0)相反。
        class PlainAttr(candidate.SM75Scheduler):
            num_spec_tokens=3
        s=PlainAttr.__new__(PlainAttr);s._spec_decode_enabled=True
        s.set_spec_decode_enabled(False)
        self.assertEqual(s.num_spec_tokens,3)

if __name__=='__main__':unittest.main(verbosity=2)