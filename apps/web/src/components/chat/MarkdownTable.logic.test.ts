import type { Element as HastElement } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast, type WordsHastOptions } from "../../markdown/wordsHast";
import { computeMarkdownTableLayout } from "./MarkdownTable.logic";

const ASSISTANT: WordsHastOptions = {
  math: false,
  breaks: false,
  escapeHtml: false,
  insights: false,
  extensions: {},
};

function parseFirstTable(markdown: string): HastElement {
  const root = wordsHast(markdown, ASSISTANT);
  const stack = [...root.children];
  while (stack.length > 0) {
    const current = stack.shift();
    if (!current || current.type !== "element") continue;
    if (current.tagName === "table") return current;
    stack.push(...current.children);
  }
  throw new Error("No table element found in markdown");
}

describe("computeMarkdownTableLayout", () => {
  it("gives a 3-column mixed CJK analytical table balanced proportions without overflowing a 46rem lane", () => {
    const table = parseFirstTable(`
| 原帖理由 | 在本项目中是否成立 | 本项目的实际情况与依据 |
| --- | --- | --- |
| 1. 多租户宿主攻击面与 OOM 隔离（担心宿主跑用户态 TCP 栈，被 IP 分片重组/乱序 TCP 缓冲/SYN flood 打爆） | 大部分不成立，但留有一小块成立 | **不成立的部分**：宿主不跑用户态 TCP 状态机；\`packet.go\` 丢弃分片和 IP Options，\`gro.go\` 失序立刻 flush，没有跨包重排状态。**依然成立的部分**：宿主仍需解析 IPv4 帧，慢客户端入向缓冲占宿主内存，详见 \`advanced-network.md\`，每个卡死的沙箱最多占 2 MiB，256 个并发卡死可由 30 秒停读强制断流兜底。 |
| 2. 单通道队头阻塞（HOL Blocking）与背压（所有流共用一条 vsock，大流量 TCP 会堵死同 VM 的 UDP/WebRTC/DNS） | 完全成立 | 这是 \`tunnet\` 真实付出的代价：确实只用 1 条 vsock 流（见 \`advanced-network.md\`），大流量 TCP 确实可能影响同走隧道的小包延迟。本项目的缓解方式：让 DNS（\`127.0.0.1:53\`）和代理（\`3128 / 1080\`）继续走独立 vsock 端口，不进 \`tun0\`，确保 DNS 不被堵死；入向队列背压信号反馈给端到端 TCP。 |
| 3. 宿主 Go 控制面零重依赖（认为 L3 必须引入庞大的 \`gvisor/pkg/tcpip\`） | 不成立 | 查 \`go.mod\` 可确认，无任何用户态协议栈依赖。因为宿主只做转发，整个 \`tunnet\` 用纯 Go 加 \`golang.org/x/sys/unix\`（\`UDP_SEGMENT\` / \`UDP_GRO\`）实现，依赖极小。 |
`);

    const layout = computeMarkdownTableLayout(table);
    expect(layout).not.toBeNull();
    expect(layout!.minWidthRem).toBeLessThan(40);
    expect(layout!.columns).toHaveLength(3);

    const [col1, col2, col3] = layout!.columns.map((column) => column.widthPercent);
    // Verdict column stays compact; detailed evidence column gets the largest share.
    expect(col2!).toBeGreaterThanOrEqual(16);
    expect(col2!).toBeLessThanOrEqual(24);
    expect(col1!).toBeGreaterThan(col2!);
    expect(col3!).toBeGreaterThanOrEqual(45);
  });

  it("keeps compact key/status columns tight while giving prose descriptions the remaining space", () => {
    const table = parseFirstTable(`
| # | Status | Description |
| --- | --- | --- |
| 1 | Done | Re-architected the connection handoff pipeline so reconnect attempts reuse existing credentials and avoid duplicate websocket handshakes. |
| 2 | Open | Investigate why high-frequency streaming frames trigger extra layout passes when multiple tables are visible in the timeline viewport. |
`);

    const layout = computeMarkdownTableLayout(table);
    expect(layout).not.toBeNull();
    expect(layout!.minWidthRem).toBeLessThan(30);

    const [indexCol, statusCol, descCol] = layout!.columns.map((column) => column.widthPercent);
    expect(indexCol!).toBeLessThan(10);
    expect(statusCol!).toBeLessThan(15);
    expect(descCol!).toBeGreaterThan(75);
  });

  it("sets a scrollable minWidthRem for wide multi-column CJK prose tables instead of crushing them", () => {
    const table = parseFirstTable(`
| 改动模块 | 现状问题分析 | 核心改造方案 | 兼容性影响 | 性能回归风险 | 回滚与验证策略 |
| --- | --- | --- | --- | --- | --- |
| 连接管理层 | 断线重连时会重复创建订阅并触发多次全量同步导致界面抖动 | 引入单调递增的会话代际编号并复用现有重连退避队列 | 兼容旧版客户端协议字段，无需强制升级远端节点 | 显著降低重连阶段的内存峰值与主线程阻塞时间 | 保留开关回退旧路径并通过端到端断网场景回归验证 |
| 渲染管线层 | 长表格在窄列场景下被压缩成单字竖排或强制横向裁切 | 根据列内容分布计算合理比例与最小可读宽度并按需横向滚动 | 纯前端样式与布局增强，不影响剪贴板与图片导出格式 | 仅在渲染表格节点时做一次线性遍历，流式输出无额外开销 | 通过浏览器测试覆盖中英文混排、宽表与长代码标识场景 |
`);

    const layout = computeMarkdownTableLayout(table);
    expect(layout).not.toBeNull();
    expect(layout!.minWidthRem).toBeGreaterThan(46);
    expect(layout!.columns).toHaveLength(6);
    const columnRems = layout!.columns.map(
      (column) => (column.widthPercent / 100) * layout!.minWidthRem,
    );
    // Compact label column fits its 5-CJK-char label; every prose column stays >= 8rem.
    expect(columnRems[0]!).toBeGreaterThanOrEqual(5);
    for (const widthRem of columnRems.slice(1)) {
      expect(widthRem).toBeGreaterThanOrEqual(8);
    }
  });

  it("returns null for raw HTML tables with colspan, nested tables, or an existing colgroup", () => {
    const spanned = parseFirstTable(
      `<table><tr><th colspan="2">Merged</th></tr><tr><td>A</td><td>B</td></tr></table>`,
    );
    const nested = parseFirstTable(
      `<table><tr><td><table><tr><td>I1</td><td>I2</td></tr></table></td><td>O1</td></tr></table>`,
    );
    const explicit: HastElement = {
      type: "element",
      tagName: "table",
      properties: {},
      children: [
        {
          type: "element",
          tagName: "colgroup",
          properties: {},
          children: [],
        },
        {
          type: "element",
          tagName: "tbody",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "tr",
              properties: {},
              children: [
                {
                  type: "element",
                  tagName: "td",
                  properties: {},
                  children: [{ type: "text", value: "A" }],
                },
                {
                  type: "element",
                  tagName: "td",
                  properties: {},
                  children: [{ type: "text", value: "B" }],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(computeMarkdownTableLayout(spanned)).toBeNull();
    expect(computeMarkdownTableLayout(nested)).toBeNull();
    expect(computeMarkdownTableLayout(explicit)).toBeNull();
  });
});
