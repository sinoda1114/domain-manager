// Cloudflare・Vercel・公開 DNS の代わり。外部には接続せず、設定をメモリーに持つ。
// 知らない宛先やパスは例外にして、テストから実物へ届かないようにする。

export const ZONE_ID = "0".repeat(32);
export const PAGES_SUBDOMAIN = "docs-site.pages.dev";
const PAGES_PER_PAGE = 10;

const json = (status, body) => Response.json(body, { status });
const cloudflareOk = (result, resultInfo) => json(200, { success: true, errors: [], result, ...(resultInfo ? { result_info: resultInfo } : {}) });
const cloudflareError = (status, code) => json(status, { success: false, errors: [{ code, message: "error" }], result: null });

export class FakeProviders {
  dnsRecords = new Map();
  vercelDomains = new Set();
  /** @type {Map<string, string>} FQDN から割り当て ID */
  pagesDomains = new Map();
  /** @type {Map<string, string>} 割り当て ID から FQDN */
  workerDomains = new Map();
  /** 割り当て ID ごとの公開先の Worker */
  workerServices = new Map();
  pagesProjects = [{ id: "pages-1", name: "docs-site", subdomain: PAGES_SUBDOMAIN }];
  /** @type {string[]} 外部の状態を変える要求の記録 */
  writes = [];
  /** @type {Set<string>} ここに入れた「メソッド パスの先頭」は 500 で失敗する */
  failures = new Set();
  /** @type {(() => Promise<void>) | undefined} 外部の状態を変える前に待たせる */
  beforeWrite;
  #sequence = 0;

  #nextId(prefix) {
    this.#sequence += 1;
    return `${prefix}-${this.#sequence}`;
  }

  addDnsRecord(record) {
    const id = this.#nextId("dns");
    this.dnsRecords.set(id, { id, type: "CNAME", ...record });
    return id;
  }

  fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const target = `${method} ${url.hostname}${url.pathname}`;
    if (method !== "GET") {
      await this.beforeWrite?.();
      this.writes.push(target);
    }
    for (const failure of this.failures) if (target.startsWith(failure)) return json(500, { success: false });

    if (url.hostname === "api.cloudflare.com") return this.#cloudflare(method, url, body);
    if (url.hostname === "api.vercel.com") return this.#vercel(method, url, body);
    // 公開 DNS には、まだ反映されていないと答える
    if (url.hostname === "cloudflare-dns.com") return json(200, { Status: 3 });
    throw new Error(`模擬していない宛先です: ${target}`);
  };

  #cloudflare(method, url, body) {
    const path = url.pathname.replace("/client/v4", "");
    if (path === `/zones/${ZONE_ID}`) return cloudflareOk({ id: ZONE_ID, name: "shinodev.com" });

    const dns = path.match(/^\/zones\/[^/]+\/dns_records(?:\/([^/]+))?$/);
    if (dns) {
      if (method === "POST") return cloudflareOk({ id: this.addDnsRecord(body) });
      if (!dns[1]) {
        const result = [...this.dnsRecords.values()].filter((record) => record.name === url.searchParams.get("name"));
        return cloudflareOk(result, { total_pages: 1 });
      }
      const record = this.dnsRecords.get(dns[1]);
      if (!record) return cloudflareError(404, 81044);
      if (method === "DELETE") this.dnsRecords.delete(dns[1]);
      return cloudflareOk(record);
    }

    if (path === "/accounts/account/pages/projects") {
      const page = Number(url.searchParams.get("page") ?? 1);
      const result = this.pagesProjects.slice((page - 1) * PAGES_PER_PAGE, page * PAGES_PER_PAGE);
      return cloudflareOk(result, { total_pages: Math.ceil(this.pagesProjects.length / PAGES_PER_PAGE) });
    }
    const pages = path.match(/^\/accounts\/account\/pages\/projects\/([^/]+)(\/domains)?(?:\/([^/]+))?$/);
    if (pages) {
      if (!pages[2]) {
        const project = this.pagesProjects.find((candidate) => candidate.name === pages[1]);
        return project ? cloudflareOk(project) : cloudflareError(404, 8000007);
      }
      if (method === "POST") {
        const id = this.#nextId("pages-domain");
        this.pagesDomains.set(body.name, id);
        return cloudflareOk({ id, name: body.name });
      }
      if (method === "DELETE") return this.pagesDomains.delete(pages[3]) ? cloudflareOk(null) : cloudflareError(404, 8000021);
      return cloudflareOk([...this.pagesDomains].map(([name, id]) => ({ id, name })), { total_pages: 1 });
    }

    if (path === "/accounts/account/workers/scripts") return cloudflareOk([{ id: "edge-worker" }]);
    if (path === "/accounts/account/workers/subdomain") return cloudflareOk({ subdomain: "example" });
    const workers = path.match(/^\/accounts\/account\/workers\/domains(?:\/([^/]+))?$/);
    if (workers) {
      if (method === "PUT") {
        const id = this.#nextId("worker-domain");
        this.workerDomains.set(id, body.hostname);
        this.workerServices.set(id, body.service);
        return cloudflareOk({ id, hostname: body.hostname });
      }
      // 実物と同じく、割り当て ID だけを受け付ける。FQDN を渡すと 404 になる
      if (method === "DELETE") return this.workerDomains.delete(decodeURIComponent(workers[1])) ? cloudflareOk(null) : cloudflareError(404, 7003);
      const hostname = url.searchParams.get("hostname");
      return cloudflareOk([...this.workerDomains].map(([id, name]) => ({ id, hostname: name, service: this.workerServices.get(id) })).filter((entry) => !hostname || entry.hostname === hostname));
    }
    throw new Error(`模擬していない Cloudflare の要求です: ${method} ${path}`);
  }

  #vercel(method, url, body) {
    if (url.pathname === "/v9/projects") return json(200, { projects: [{ id: "prj_1", name: "demo-app", link: { org: "example", repo: "demo-app" } }] });
    if (url.pathname === "/v9/projects/prj_1") return json(200, { id: "prj_1", name: "demo-app" });
    const domains = url.pathname.match(/^\/v\d+\/projects\/prj_1\/domains(?:\/([^/]+))?$/);
    if (domains) {
      if (method === "POST") {
        if (this.vercelDomains.has(body.name)) return json(409, { error: { code: "domain_already_in_use" } });
        this.vercelDomains.add(body.name);
        return json(200, { name: body.name });
      }
      if (!this.vercelDomains.has(domains[1])) return json(404, { error: { code: "not_found" } });
      if (method === "DELETE") this.vercelDomains.delete(domains[1]);
      return json(200, { name: domains[1] });
    }
    throw new Error(`模擬していない Vercel の要求です: ${method} ${url.pathname}`);
  }
}
