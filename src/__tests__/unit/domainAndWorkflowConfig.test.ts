import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import worker from "../../worker/index.ts";
import {
  CANONICAL_APP_ORIGIN,
  CANONICAL_APP_HOSTNAME,
  APEX_APP_ORIGIN,
  APEX_APP_HOSTNAME,
  LEGACY_APP_ORIGIN,
  LEGACY_APP_HOSTNAME,
  ALLOWED_PRODUCTION_ORIGINS,
} from "../../config/domains.ts";

describe("ZANA Domain Configuration & Gated Workflow Verification", () => {
  it("defines https://www.zana-ai.tech as canonical origin while preserving apex and legacy origins", () => {
    expect(CANONICAL_APP_ORIGIN).toBe("https://www.zana-ai.tech");
    expect(CANONICAL_APP_HOSTNAME).toBe("www.zana-ai.tech");
    expect(APEX_APP_ORIGIN).toBe("https://zana-ai.tech");
    expect(APEX_APP_HOSTNAME).toBe("zana-ai.tech");
    expect(LEGACY_APP_ORIGIN).toBe("https://zana.idggov.tech");
    expect(LEGACY_APP_HOSTNAME).toBe("zana.idggov.tech");
    expect(ALLOWED_PRODUCTION_ORIGINS).toContain("https://www.zana-ai.tech");
    expect(ALLOWED_PRODUCTION_ORIGINS).toContain("https://zana-ai.tech");
    expect(ALLOWED_PRODUCTION_ORIGINS).toContain("https://zana.idggov.tech");
  });

  it("includes canonical metadata, robots.txt, and sitemap.xml pointing to https://www.zana-ai.tech", () => {
    const root = process.cwd();
    const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const robotsTxt = fs.readFileSync(path.join(root, "public/robots.txt"), "utf8");
    const sitemapXml = fs.readFileSync(path.join(root, "public/sitemap.xml"), "utf8");

    expect(indexHtml).toContain('<link rel="canonical" href="https://www.zana-ai.tech/" />');
    expect(indexHtml).toContain('<meta property="og:url" content="https://www.zana-ai.tech/" />');
    expect(robotsTxt).toContain("Sitemap: https://www.zana-ai.tech/sitemap.xml");
    expect(sitemapXml).toContain("<loc>https://www.zana-ai.tech/</loc>");
    expect(sitemapXml).toContain("<loc>https://www.zana-ai.tech/login</loc>");
    expect(sitemapXml).toContain("<loc>https://www.zana-ai.tech/register</loc>");
  });

  it("enforces CORS for canonical, apex, and legacy origins while rejecting untrusted origins", async () => {
    const mockEnv = {
      GEMINI_API_KEY: "test-key",
      ALLOWED_ORIGINS: "https://www.zana-ai.tech,https://zana-ai.tech,https://zana.idggov.tech",
    } as never;

    for (const allowedOrigin of [CANONICAL_APP_ORIGIN, APEX_APP_ORIGIN, LEGACY_APP_ORIGIN]) {
      const res = await worker.fetch(
        new Request(`${allowedOrigin}/api/health`, {
          method: "GET",
          headers: { Origin: allowedOrigin },
        }),
        mockEnv
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(allowedOrigin);
      expect(res.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    }

    for (const evilOrigin of ["https://evil.example", "https://not-zana-ai.tech"]) {
      const res = await worker.fetch(
        new Request(`${CANONICAL_APP_ORIGIN}/api/health`, {
          method: "GET",
          headers: { Origin: evilOrigin },
        }),
        mockEnv
      );
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
  });

  it("repairs ci.yml conditions so dry-run runs on main dispatches while deploy, verify, smoke-tests, and release require DEPLOY confirmation", () => {
    const ciYml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");

    expect(ciYml).toMatch(/confirm_deploy:[\s\S]{0,200}type: choice[\s\S]{0,160}- "DEPLOY"/);
    expect(ciYml).toMatch(
      /wrangler-dry-run:\s*\n\s*name: Cloudflare Worker Dry-Run\s*\n\s*needs: build\s*\n\s*if: \(github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'\) \|\| github\.event_name == 'pull_request' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\)/
    );
    const extractJobNeeds = (jobName: string): string[] => {
      const jobMatch = ciYml.match(new RegExp(`^  ${jobName}:\\r?\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:|(?![\\s\\S]))`, "m"));
      expect(jobMatch, `Missing ${jobName} job in ci.yml`).not.toBeNull();
      const jobBlock = jobMatch![1];
      const inlineMatch = jobBlock.match(/^\s{4}needs:\s*\[([^\]]*)\]/m);
      if (inlineMatch) {
        return inlineMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
      }
      const blockMatch = jobBlock.match(/^\s{4}needs:\s*\r?\n((?:\s{6}-\s+[^\r\n]+\r?\n?)+)/m);
      expect(blockMatch, `Missing needs declaration on ${jobName}`).not.toBeNull();
      return blockMatch![1]
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*-\s*/, "").trim())
        .filter(Boolean);
    };

    expect(ciYml).toMatch(
      /deploy-worker:\s*\n\s*name: Deploy Cloudflare Worker\s*\n\s*needs:[\s\S]{0,200}?if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.event\.inputs\.confirm_deploy == 'DEPLOY'/
    );
    expect(extractJobNeeds("deploy-worker")).toEqual(
      expect.arrayContaining(["validate", "build", "wrangler-dry-run", "security-checks", "firestore-rules"])
    );
    expect(ciYml).toMatch(
      /verify-worker:[\s\S]{0,200}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.event\.inputs\.confirm_deploy == 'DEPLOY'/
    );
    expect(ciYml).toMatch(
      /smoke-tests:[\s\S]{0,200}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.event\.inputs\.confirm_deploy == 'DEPLOY'/
    );
    expect(ciYml).toMatch(
      /release:[\s\S]{0,250}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.event\.inputs\.confirm_deploy == 'DEPLOY'/
    );
    expect(extractJobNeeds("report-status")).toEqual(
      expect.arrayContaining([
        "validate",
        "build",
        "wrangler-dry-run",
        "deploy-worker",
        "verify-worker",
        "smoke-tests",
        "security-checks",
        "firestore-rules",
        "release",
      ])
    );
  });

  it("publishes all eight ZANA commit statuses against PR head SHA on pull_request and github.sha otherwise", () => {
    const ciYml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    const reportStatusMatch = ciYml.match(/\n  report-status:\n([\s\S]*)$/);
    expect(reportStatusMatch).not.toBeNull();
    const reportStatusJob = reportStatusMatch ? reportStatusMatch[1] : "";

    expect(reportStatusJob).toContain(
      "TARGET_SHA: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}"
    );
    expect(reportStatusJob).toContain('SHA="$TARGET_SHA"');
    expect(reportStatusJob).toContain('"/repos/${REPO}/statuses/${SHA}"');
    expect(reportStatusJob).not.toContain('SHA="${{ github.sha }}"');

    for (const ctx of [
      "ZANA/validate",
      "ZANA/build",
      "ZANA/wrangler-dry-run",
      "ZANA/deploy",
      "ZANA/verify",
      "ZANA/smoke",
      "ZANA/security",
      "ZANA/release",
    ]) {
      expect(reportStatusJob).toContain(`post_status "${ctx}"`);
    }

    const resolveStatusSha = (eventName: string, prHeadSha: string | undefined, githubSha: string) =>
      eventName === "pull_request" && prHeadSha ? prHeadSha : githubSha;

    expect(resolveStatusSha("pull_request", "e009b8e010000972e79190708b8e8218e597add3", "968a2738c75fea0166036bc7cdfe55a0e680be99")).toBe(
      "e009b8e010000972e79190708b8e8218e597add3"
    );
    expect(resolveStatusSha("push", undefined, "e009b8e010000972e79190708b8e8218e597add3")).toBe(
      "e009b8e010000972e79190708b8e8218e597add3"
    );
    expect(resolveStatusSha("workflow_dispatch", undefined, "260cf4c930ddc813e10154fa397278dc0d19070a")).toBe(
      "260cf4c930ddc813e10154fa397278dc0d19070a"
    );
  });

  it("isolates CI concurrency per event and ref while serializing deploy-worker", () => {
    const ciYml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    const topConcurrencyMatch = ciYml.match(/\nconcurrency:\n([\s\S]*?)\npermissions:/);
    expect(topConcurrencyMatch).not.toBeNull();
    const topConcurrency = topConcurrencyMatch ? topConcurrencyMatch[1] : "";
    expect(topConcurrency).toContain("github.event_name");
    expect(topConcurrency).toContain("github.event.pull_request.number");
    expect(topConcurrency).toContain("github.ref");
    expect(topConcurrency).toContain("cancel-in-progress: ${{ github.event_name != 'workflow_dispatch' }}");

    const deployMatch = ciYml.match(/\n  deploy-worker:\n([\s\S]*?)\n  verify-worker:/);
    expect(deployMatch).not.toBeNull();
    const deployJob = deployMatch ? deployMatch[1] : "";
    expect(deployJob).toMatch(/concurrency:\s*\n\s*group:\s*production-deployment\s*\n\s*cancel-in-progress:\s*false/);
  });

  it("hardens critical-change-policy.yml for renames, fail-closed API checks, timeouts, and untrusted-code isolation", () => {
    const policyYml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/critical-change-policy.yml"), "utf8");
    expect(policyYml).toContain("pull_request_target:");
    expect(policyYml).not.toContain("actions/checkout");
    expect(policyYml).toContain("timeout-minutes: 5");
    expect(policyYml).toMatch(/concurrency:\s*\n\s*group:\s*\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number\s*\}\}\s*\n\s*cancel-in-progress:\s*true/);
    expect(policyYml).toContain("file.previous_filename");
    expect(policyYml).toContain("MAX_PR_FILES = 3000");
    expect(policyYml).toContain("files.length !== reportedChangedFiles");
    expect(policyYml).toContain("core.summary");
    expect(policyYml).toContain("finalization-approved");
    expect(policyYml).toContain("const AUTHORIZED_APPROVAL_ACTOR = 'addmin-official'");
    expect(policyYml).not.toContain("@addmin-official");
    expect(policyYml).toContain("github.rest.issues.listEvents");
    expect(policyYml).toContain("context.payload.sender?.login");
    expect(policyYml).toContain("context.actor");
    expect(policyYml).toContain("approved && !actorAuthorized");
  });

  it("keeps deploy-worker strictly code-only with zero remote D1 migrations or secret mutations", () => {
    const ciYml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    const deployMatch = ciYml.match(/\n  deploy-worker:\n([\s\S]*?)\n  verify-worker:/);
    expect(deployMatch).not.toBeNull();
    const deployJob = deployMatch ? deployMatch[1] : "";

    expect(deployJob).not.toMatch(/wrangler\s+d1/i);
    expect(deployJob).not.toMatch(/wrangler\s+secret\s+put/i);
    expect(deployJob).toContain("CLOUDFLARE_API_TOKEN");
    expect(deployJob).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(deployJob).toContain("VITE_API_BASE_URL");
    expect(deployJob).toContain("npx wrangler deploy --config wrangler.production.json --keep-vars");
  });

  it("reconciles wrangler.jsonc Custom Domains and Production KV bindings safely", () => {
    const rawWrangler = fs.readFileSync(path.join(process.cwd(), "wrangler.jsonc"), "utf8");
    const stripped = rawWrangler
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,\s*([}\]])/g, "$1");
    const cfg = JSON.parse(stripped) as {
      routes?: Array<{ pattern: string; custom_domain?: boolean }>;
      kv_namespaces?: Array<{ binding: string; id: string; preview_id?: string }>;
    };

    const routes = cfg.routes || [];
    expect(routes).toEqual([
      { pattern: "zana-ai.tech", custom_domain: true },
      { pattern: "zana.idggov.tech", custom_domain: true },
    ]);
    expect(routes.some((r) => r.pattern === "www.zana-ai.tech")).toBe(false);

    const kvs = cfg.kv_namespaces || [];
    expect(kvs.find((k) => k.binding === "LEARNING_RECORDS_KV")).toEqual({
      binding: "LEARNING_RECORDS_KV",
      id: "9ff7b6464e6c458b996c5ad1110ed4df",
    });
    expect(kvs.find((k) => k.binding === "RATE_LIMIT_KV")).toEqual({
      binding: "RATE_LIMIT_KV",
      id: "02f342188c8740b0ada898c36791e4a3",
      preview_id: "30c8a380662b489d85edc0dafc5b3858",
    });
  });
});
