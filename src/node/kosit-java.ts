// The official KoSIT validator (Java, itplr-kosit/validator) run as a local daemon next to the app's own engine.
// - jar: validator-<v>-standalone.jar, bundled with the extension or downloaded once from Maven Central (sha256 checked)
// - Java: JAVA_HOME, `java` on PATH, macOS java_home, or an Eclipse Temurin JRE downloaded once into the cache dir
// - daemon: `java -jar … -D -G -H 127.0.0.1 -P <port>`, one request per validation (POST the XML, get the report XML)
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const KOSIT_VERSION = "1.6.3";
const JAR = `validator-${KOSIT_VERSION}-standalone.jar`;
const JAR_URLS = [
  `https://repo1.maven.org/maven2/org/kosit/validator/${KOSIT_VERSION}/${JAR}`,
  `https://github.com/itplr-kosit/validator/releases/download/v${KOSIT_VERSION}/${JAR}`,
];
const JAR_SHA256 = "799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9";
const JRE_MAJOR = 21;

export interface KositOptions {
  /** Directory with scenarios.xml and resources/ (validator-configuration-xrechnung). */
  configDir: string;
  /** A bundled jar, if any. */
  jar?: string;
  /** Where downloaded jar / JRE are kept. */
  cacheDir?: string;
  log?: (msg: string) => void;
}
export interface KositReply { status: number; reportXml: string }

export const defaultCacheDir = () =>
  process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || os.homedir(), "pdf-md-xml")
    : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Caches", "pdf-md-xml")
      : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "pdf-md-xml");

async function download(url: string, to: string, sha256?: string, headers: Record<string, string> = {}) {
  const r = await fetch(url, { redirect: "follow", headers: { "User-Agent": "pdf-md-xml", ...headers } });
  if (!r.ok) throw new Error(`download ${url}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (sha256 && createHash("sha256").update(buf).digest("hex") !== sha256) throw new Error(`checksum mismatch for ${url}`);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.writeFile(to + ".part", buf);
  await fsp.rename(to + ".part", to);
}

async function javaMajor(java: string): Promise<number> {
  const { stderr, stdout } = await run(java, ["-version"], { timeout: 20000 });
  const m = /version "(\d+)(?:\.(\d+))?/.exec(stderr + stdout);
  if (!m) return 0;
  return m[1] === "1" ? Number(m[2]) : Number(m[1]);
}

const exe = (p: string) => p + (process.platform === "win32" ? ".exe" : "");
function findIn(dir: string): string | null {
  // a Temurin archive unpacks to jdk-21…-jre/(Contents/Home/)bin/java
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir)) {
    for (const sub of ["bin", path.join("Contents", "Home", "bin")]) {
      const j = exe(path.join(dir, e, sub, "java"));
      if (fs.existsSync(j)) return j;
    }
  }
  return null;
}

async function downloadJre(cacheDir: string, log: (m: string) => void): Promise<string> {
  const dir = path.join(cacheDir, `jre-${JRE_MAJOR}`);
  const os_ = ({ darwin: "mac", win32: "windows", linux: "linux" } as Record<string, string>)[process.platform];
  const arch = ({ arm64: "aarch64", x64: "x64" } as Record<string, string>)[process.arch];
  if (!os_ || !arch) throw new Error(`no Temurin JRE for ${process.platform}/${process.arch}: install Java ${JRE_MAJOR}+ yourself`);
  log(`Downloading Eclipse Temurin JRE ${JRE_MAJOR} (${os_}/${arch}, about 50 MB, once) …`);
  let link = "", sum = "", name = "";
  try {
    const r = await fetch(`https://api.adoptium.net/v3/assets/latest/${JRE_MAJOR}/hotspot?image_type=jre&os=${os_}&architecture=${arch}&vendor=eclipse`);
    const a = (await r.json()) as { binary: { package: { link: string; checksum: string; name: string } } }[];
    ({ link, checksum: sum, name } = a[0].binary.package);
  } catch {
    // same binaries, published as GitHub releases by Adoptium
    const r = await fetch(`https://api.github.com/repos/adoptium/temurin${JRE_MAJOR}-binaries/releases/latest`, { headers: { "User-Agent": "pdf-md-xml" } });
    const rel = (await r.json()) as { assets?: { name: string; browser_download_url: string }[]; message?: string };
    if (!rel.assets) throw new Error(`no Java 11+ found and the Temurin JRE download failed (${rel.message || `HTTP ${r.status}`}): install Java 11+ (e.g. from adoptium.net)`);
    const want = new RegExp(`OpenJDK${JRE_MAJOR}U-jre_${arch}_${os_}_hotspot_.*\\.(tar\\.gz|zip)$`);
    const asset = rel.assets.find((x) => want.test(x.name));
    const shaAsset = asset && rel.assets!.find((x) => x.name === asset.name + ".sha256.txt");
    if (!asset) throw new Error("could not find a Temurin JRE download");
    link = asset.browser_download_url; name = asset.name;
    if (shaAsset) sum = (await (await fetch(shaAsset.browser_download_url)).text()).trim().split(/\s+/)[0];
  }
  const archive = path.join(cacheDir, name);
  await download(link, archive, sum || undefined);
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  await run("tar", ["-xf", archive, "-C", dir], { timeout: 300000 }); // bsdtar on macOS/Windows 10+ also reads .zip
  await fsp.rm(archive, { force: true });
  const java = findIn(dir);
  if (!java) throw new Error("the downloaded JRE has no bin/java");
  return java;
}

export async function findJava(cacheDir: string, log: (m: string) => void, allowDownload = true): Promise<{ java: string; how: string }> {
  const candidates: [string, string][] = [];
  if (process.env.JAVA_HOME) candidates.push([exe(path.join(process.env.JAVA_HOME, "bin", "java")), "JAVA_HOME"]);
  if (process.platform === "darwin") {
    try { candidates.push([path.join((await run("/usr/libexec/java_home", [])).stdout.trim(), "bin", "java"), "java_home"]); } catch { /* none */ }
  }
  candidates.push(["java", "PATH"]);
  const cached = findIn(path.join(cacheDir, `jre-${JRE_MAJOR}`));
  if (cached) candidates.push([cached, "downloaded Temurin JRE"]);
  for (const [j, how] of candidates) {
    try { if ((await javaMajor(j)) >= 11) return { java: j, how }; } catch { /* not usable */ }
  }
  if (!allowDownload) throw new Error("no Java 11+ found");
  return { java: await downloadJre(cacheDir, log), how: "downloaded Temurin JRE" };
}

const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  s.on("error", rej);
});

export class KositDaemon {
  private proc: ChildProcess | null = null;
  private ready: Promise<string> | null = null;
  info = "";
  constructor(private o: KositOptions) {}

  private get log() { return this.o.log || (() => {}); }

  /** Starts the daemon once; resolves to its base URL. */
  start(): Promise<string> {
    this.ready ??= this.boot();
    this.ready.catch(() => { this.ready = null; this.stop(); });
    return this.ready;
  }

  private async boot(): Promise<string> {
    const cache = this.o.cacheDir || defaultCacheDir();
    let jar = this.o.jar && fs.existsSync(this.o.jar) ? this.o.jar : path.join(cache, JAR);
    if (!fs.existsSync(jar)) {
      this.log(`Downloading KoSIT validator ${KOSIT_VERSION} …`);
      let err: unknown = null;
      for (const u of JAR_URLS) { try { await download(u, jar, JAR_SHA256); err = null; break; } catch (e) { err = e; } }
      if (err) throw err;
    }
    const { java, how } = await findJava(cache, this.log);
    const port = await freePort();
    const cfg = this.o.configDir;
    this.proc = spawn(java, ["-Xmx1g", "-jar", jar, "-s", path.join(cfg, "scenarios.xml"), "-r", cfg, "-D", "-G", "-H", "127.0.0.1", "-P", String(port)],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    this.proc.stdout!.on("data", (d) => (out = (out + d).slice(-4000)));
    this.proc.stderr!.on("data", (d) => (out = (out + d).slice(-4000)));
    const exited = new Promise<never>((_, rej) => this.proc!.on("exit", (c) => rej(new Error(`KoSIT validator exited (${c}): ${out.trim().slice(-800)}`))));
    const url = `http://127.0.0.1:${port}/`;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const up = await Promise.race([fetch(url + "server/health").then((r) => r.ok).catch(() => false), exited]);
      if (up) {
        const v = await javaMajor(java).catch(() => 0);
        this.info = `KoSIT Validator ${KOSIT_VERSION} (Java ${v}, ${how})`;
        return url;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`KoSIT validator did not start within 120 s: ${out.trim().slice(-800)}`);
  }

  async validate(xml: string | Uint8Array): Promise<KositReply> {
    const url = await this.start();
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml as BodyInit });
    return { status: r.status, reportXml: await r.text() };
  }

  stop() { try { this.proc?.kill(); } catch { /* gone */ } this.proc = null; }
}
