"""sm75-engine-probe 入口：env 读取 → runtime 选择 → 守护循环。启动方式见 README。"""
import sys

from probe_core import main

if __name__ == "__main__":
    sys.exit(main())
