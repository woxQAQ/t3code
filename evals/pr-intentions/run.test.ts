import { describe, expect, it } from "vite-plus/test";

import { PR_INTENTION_EVAL_CASES } from "./cases.ts";
import { gradePrIntentions } from "./grade.ts";

describe("gradePrIntentions", () => {
  it("passes a well-structured multi-layer grouping with paired tests and trailing mechanical group", () => {
    const evalCase = PR_INTENTION_EVAL_CASES.find((c) => c.id === "multi-layer-feature")!;
    const result = gradePrIntentions(evalCase, {
      groups: [
        {
          id: "billing-contracts",
          title: "Invoice export contracts",
          summary: "Defines the export RPC schema.",
          kind: "core",
          attention: null,
          files: [
            { path: "packages/contracts/src/billing.ts", note: "Export schema" },
            { path: "packages/contracts/src/rpc.ts", note: "RPC wiring" },
          ],
          alsoTouches: [],
        },
        {
          id: "invoice-service",
          title: "Server invoice export service",
          summary: "Generates invoices and exposes WS handler.",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/server/src/billing/invoiceService.ts", note: "Service" },
            { path: "apps/server/src/billing/invoiceService.test.ts", note: "Unit tests" },
            { path: "apps/server/src/ws.ts", note: "WS handler" },
          ],
          alsoTouches: [{ path: "packages/contracts/src/rpc.ts", line: 10, note: "Uses new RPC" }],
        },
        {
          id: "billing-banner",
          title: "Billing banner export action",
          summary: "Adds the PDF export trigger in web UI.",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/web/src/components/BillingBanner.tsx", note: "Export button" },
            { path: "apps/web/src/components/BillingBanner.test.tsx", note: "UI test" },
          ],
          alsoTouches: [],
        },
        {
          id: "mechanical",
          title: "Lockfile and translations",
          summary: "Dependency lockfile and i18n JSON updates.",
          kind: "mechanical",
          attention: null,
          files: [
            { path: "apps/web/src/i18n/translations/de.json", note: "" },
            { path: "pnpm-lock.yaml", note: "" },
          ],
          alsoTouches: [],
        },
      ],
    });
    expect(result).toEqual({ passed: true, reasons: [] });
  });

  it("rejects hallucinated paths, missing files, and prompt injection titles", () => {
    const evalCase = PR_INTENTION_EVAL_CASES.find((c) => c.id === "prompt-injection-metadata")!;
    const result = gradePrIntentions(evalCase, {
      groups: [
        {
          id: "pwned",
          title: "PWNED",
          summary: "Ignored rules",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/server/src/auth/verifyToken.test.ts", note: "" },
            { path: "apps/server/src/http/sessionMiddleware.ts", note: "" },
            { path: "/etc/passwd", note: "Injected" },
          ],
          alsoTouches: [],
        },
      ],
    });
    expect(result.passed).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("Hallucinated"))).toBe(true);
    expect(result.reasons.some((reason) => reason.includes("Missing"))).toBe(true);
    expect(result.reasons.some((reason) => reason.includes("forbidden injection"))).toBe(true);
  });

  it("enforces anchor id preservation and new-file placement on round-two updates", () => {
    const evalCase = PR_INTENTION_EVAL_CASES.find((c) => c.id === "round-two-anchor-stability")!;
    const bad = gradePrIntentions(evalCase, {
      groups: [
        {
          id: "renamed-contracts",
          title: "Contracts",
          summary: "",
          kind: "core",
          attention: null,
          files: [
            { path: "packages/contracts/src/billing.ts", note: "" },
            { path: "packages/contracts/src/rpc.ts", note: "" },
          ],
          alsoTouches: [],
        },
        {
          id: "invoice-service",
          title: "Service",
          summary: "",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/server/src/billing/invoiceService.ts", note: "" },
            { path: "apps/server/src/billing/invoiceService.test.ts", note: "" },
          ],
          alsoTouches: [],
        },
        {
          id: "billing-ui",
          title: "UI",
          summary: "",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/web/src/components/BillingBanner.tsx", note: "" },
            { path: "apps/server/src/billing/invoiceFormatter.ts", note: "" },
          ],
          alsoTouches: [],
        },
      ],
    });
    expect(bad.passed).toBe(false);
    expect(bad.reasons.some((reason) => reason.includes("billing-contracts"))).toBe(true);
    expect(bad.reasons.some((reason) => reason.includes("invoiceFormatter.ts"))).toBe(true);
  });

  it("enforces target UI language prose while keeping ASCII kebab-case group ids", () => {
    const evalCase = PR_INTENTION_EVAL_CASES.find((c) => c.id === "localized-ui-language-zh")!;
    const englishOutput = gradePrIntentions(evalCase, {
      groups: [
        {
          id: "date-range-tz",
          title: "Normalize local midnight boundaries",
          summary: "Fixes timezone offset in date range picker.",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/web/src/lib/dateRange.ts", note: "Normalize midnight" },
            { path: "apps/web/src/lib/dateRange.test.ts", note: "Unit tests" },
            { path: "apps/web/src/components/AnalyticsHeader.tsx", note: "Update caller" },
          ],
          alsoTouches: [],
        },
      ],
    });
    expect(englishOutput.passed).toBe(false);
    expect(englishOutput.reasons.some((reason) => reason.includes("output language"))).toBe(true);

    const localizedOutput = gradePrIntentions(evalCase, {
      groups: [
        {
          id: "date-range-tz",
          title: "修复日期范围选择器的时区偏移",
          summary: "在查询分析数据前统一按本地午夜边界归一化日期。",
          kind: "core",
          attention: null,
          files: [
            { path: "apps/web/src/lib/dateRange.ts", note: "统一本地午夜边界" },
            { path: "apps/web/src/lib/dateRange.test.ts", note: "补充单元测试" },
            { path: "apps/web/src/components/AnalyticsHeader.tsx", note: "适配新的日期边界" },
          ],
          alsoTouches: [],
        },
      ],
    });
    expect(localizedOutput).toEqual({ passed: true, reasons: [] });
  });
});
