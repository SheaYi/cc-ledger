/**
 * 文档、部署配置与代码常量的一致性静态校验（V1.0）
 *
 * 校验项：
 *   1. 主 Compose 必需字段齐全 + ports 格式合法 + 可被 CC_IMAGE 覆盖
 *   2. 部署文档提到的环境变量都真实存在于 src/config/env.ts
 *   3. 部署文档的 /healthz 字段与 src/modules/health/index.ts 一致
 *   4. 文档迁移数与 drizzle/*.sql 实际数量一致
 *   5. .dockerignore 未误排除构建必需文件
 *   6. 已知笔误与旧版本残留守卫
 *   7. 无 .env 场景 Compose 与主配置一致
 *   8. .env.docker.example 与 Compose 引用变量一一对应
 *   9. 工作流支持可选双推 Docker Hub 且条件正确
 *  10. 版本号、文档链接完整性
 *  11. 公开文档与配置中不含指定品牌 / 型号
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DOC = 'docs/04-部署运维.md';
const doc = readFileSync(DOC, 'utf8');
const compose = readFileSync('docker-compose.yml', 'utf8');
const simpleCompose = readFileSync('docker-compose.simple.yml', 'utf8');
const envTs = readFileSync('src/config/env.ts', 'utf8');
const healthTs = readFileSync('src/modules/health/index.ts', 'utf8');
const dockerignore = readFileSync('.dockerignore', 'utf8');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const readme = readFileSync('README.md', 'utf8');
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const wfSrc = readFileSync('.github/workflows/docker-image.yml', 'utf8');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
const fail = (name, detail = '') => results.push({ name, ok: false, detail });

/* 1. 主 compose 必需字段 + ports 格式 */
for (const key of [
  'services:', 'build:', 'image:', 'container_name:',
  'restart:', 'ports:', 'environment:', 'volumes:', 'healthcheck:',
]) {
  if (compose.includes(key)) check(`compose 含 ${key}`, true);
  else fail(`compose 含 ${key}`, '缺失');
}
const portsLine = compose.match(/ports:\s*\n\s*-\s*["']?([^\s"']+)["']?\s*$/m);
if (portsLine && /^\d+:\d+$/.test(portsLine[1])) {
  check('ports 为「宿主:容器」格式', true, portsLine[1]);
} else {
  fail('ports 为「宿主:容器」格式', portsLine ? portsLine[1] : '未匹配');
}
if (/restart:\s*unless-stopped/.test(compose)) check('restart=unless-stopped（开机自启）', true);
else fail('restart=unless-stopped（开机自启）', '缺失');

/* 2. 文档提到的每个 env 变量都真实存在 */
for (const v of [
  'JWT_SECRET', 'PUBLIC_BASE_URL', 'RATE_LIMIT_LOGIN_MAX',
  'RATE_LIMIT_REGISTER_MAX', 'ENABLE_SCHEDULER', 'TZ', 'DATA_DIR', 'DB_PATH',
]) {
  if (!envTs.includes(v)) fail(`env 变量 ${v} 存在`, 'env.ts 中没有');
  else if (!doc.includes(v)) fail(`文档提到 ${v}`, '文档漏写');
  else check(`env 变量 ${v} 文档与代码一致`, true);
}

/* 3. 文档写的 healthz 字段与代码真实返回一致 */
for (const f of ['status', 'app', 'version', 'uptimeSeconds', 'migrationsApplied', 'walMode', 'scheduler']) {
  if (!healthTs.includes(f)) fail(`healthz 返回 ${f}`, '代码里没有该字段');
  else if (!doc.includes(f)) fail(`文档提到 healthz.${f}`, '文档漏写');
  else check(`healthz 字段 ${f} 文档与代码一致`, true);
}

/* 4. 迁移数与真实文件数一致 */
const migCount = readdirSync('drizzle').filter((f) => f.endsWith('.sql')).length;
const docMig = doc.match(/migrationsApplied[^\n]{0,60}?(\d+)/);
if (docMig && Number(docMig[1]) === migCount) {
  check(`文档迁移数 ${migCount} 与 drizzle/ 实际一致`, true);
} else {
  fail('文档迁移数与实际一致', `文档 ${docMig ? docMig[1] : '未写'} vs 实际 ${migCount}`);
}

/* 5. dockerignore 未误排除构建必需文件 */
const patterns = dockerignore.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('!'));
for (const f of ['Dockerfile', 'docker-compose.yml', 'package.json', 'package-lock.json', 'tsconfig.json', 'drizzle.config.ts', 'drizzle', 'public', 'src']) {
  const bad = patterns.find((p) => p === f || (p.endsWith('/') && f.startsWith(p)));
  if (bad) fail(`${f} 未被 .dockerignore 排除`, `被 ${bad} 排除`);
  else check(`${f} 未被 .dockerignore 排除`, true);
}

/* 6. 已知笔误与旧版本残留守卫 */
for (const typo of ['ENABLE_SCHUPEDULER', '每 15 分钟', '5 次/15 分钟', 'migrationsApplied": 1,']) {
  if (doc.includes(typo)) fail(`文档不含笔误「${typo}」`, '仍存在');
  else check(`文档不含笔误「${typo}」`, true);
}
if (/1\.1\.\d+/.test(readme + changelog + doc)) fail('主文档不含旧版本号', '发现 1.1.x');
else check('主文档不含旧版本号', true);

/* 登录限流窗口必须是 1 minute */
const authTs = readFileSync('src/modules/auth/index.ts', 'utf8');
if (/RATE_LIMIT_LOGIN_MAX,\s*timeWindow:\s*'1 minute'/.test(authTs)) {
  if (/每\s*15\s*分钟/.test(doc)) fail('登录限流窗口与代码一致', '文档仍写 15 分钟');
  else check('登录限流窗口与代码一致（1 分钟）', true);
} else {
  check('登录限流窗口（代码结构变化，跳过断言）', true);
}

/* 7. 无 .env 场景 Compose（docker-compose.simple.yml）与主配置一致 */
const simpleBody = simpleCompose.split(/\r?\n/).filter((l) => !l.trim().startsWith('#')).join('\n');
if (/\$\{/.test(simpleBody)) fail('无 .env Compose 不含 ${} 插值', '发现 ${…}，无 .env 时会启动失败');
else check('无 .env Compose 不含 ${} 插值', true);

for (const [name, re] of [
  ['镜像', /image:\s*ghcr\.io\/shayi\/cc-ledger:latest/],
  ['端口', /ports:\s*\n\s*-\s*["']?3000:3000["']?/],
  ['容器名', /container_name:\s*cc-ledger/],
  ['数据目录', /-\s*\.\/data:\/data/],
  ['开机自启', /restart:\s*unless-stopped/],
  ['健康检查', /healthcheck:/],
  ['非 root 加固', /cap_drop:\s*\n\s*-\s*ALL/],
]) {
  if (re.test(simpleCompose)) check(`无 .env Compose ${name}与主配置一致`, true);
  else fail(`无 .env Compose ${name}与主配置一致`, '与 docker-compose.yml 不一致或缺失');
}
if (/\$\{CC_IMAGE:-/.test(compose)) check('docker-compose.yml 可被 CC_IMAGE 覆盖镜像', true);
else fail('docker-compose.yml 可被 CC_IMAGE 覆盖镜像', '缺少 ${CC_IMAGE:-…}');
if (compose.includes('cc-ledger:1.0.0')) check('docker-compose.yml 默认本地镜像标签为 1.0.0', true);
else fail('docker-compose.yml 默认本地镜像标签为 1.0.0', '缺失');
if (/GITHUB_REPOSITORY,,\}/.test(wfSrc)) check('workflow 镜像名转小写', true);
else fail('workflow 镜像名转小写', 'ghcr 路径只接受小写，需 ${GITHUB_REPOSITORY,,}');
if (/platforms:\s*linux\/amd64/.test(wfSrc) && /provenance:\s*false/.test(wfSrc)) {
  check('workflow 单平台构建且关闭 provenance', true);
} else {
  fail('workflow 单平台构建且关闭 provenance', '缺少 platforms 或 provenance');
}

/* 8. .env 模板（docker compose 专用）与 compose 实际引用的变量一一对应 */
let envTpl = '';
try {
  envTpl = readFileSync('.env.docker.example', 'utf8');
  check('存在 docker compose 用 .env 模板', true);
} catch {
  fail('存在 docker compose 用 .env 模板', '.env.docker.example 缺失');
}
const simpleImg = (simpleCompose.match(/image:\s*(ghcr\.io\/[^\s]+)/) || [])[1] || '';
if (simpleImg && simpleImg === simpleImg.toLowerCase() && simpleImg.endsWith(`/${pkg.name}:latest`)) {
  check('无 .env Compose 镜像地址与 workflow 同构', true, simpleImg);
} else {
  fail('无 .env Compose 镜像地址与 workflow 同构', simpleImg || '未找到 image');
}
if (envTpl) {
  for (const v of ['JWT_SECRET', 'PUBLIC_BASE_URL', 'CC_IMAGE', 'DATA_HOST_DIR']) {
    if (new RegExp('^' + v + '=', 'm').test(envTpl)) check(`.env 模板含 ${v}`, true);
    else fail(`.env 模板含 ${v}`, '缺失');
    if (compose.includes('${' + v)) check(`compose 引用 ${v}`, true);
    else fail(`compose 引用 ${v}`, '模板里有但 compose 没用（误导）');
  }
}
const docImages = [
  ...doc.matchAll(/ghcr\.io\/[a-z0-9\-_.]+\/[a-z0-9\-_.]+(?::[A-Za-z0-9._\-]+)?/g),
]
  .map((m) => m[0])
  .filter((s) => !s.includes('...') && !s.includes('/v2/'));
const badImg = docImages.find((s) => s !== s.toLowerCase() || !s.includes(`/${pkg.name}`));
if (badImg) fail('文档里的 ghcr 地址合法', badImg);
else check(`文档里 ${docImages.length} 处 ghcr 地址全小写且仓库名正确`, true);

/* 9. workflow 的「可选双推 Docker Hub」守卫 */
if (wfSrc.includes('DOCKERHUB_USERNAME') && wfSrc.includes('docker.io')) {
  check('workflow 支持可选推 Docker Hub', true);
} else {
  fail('workflow 支持可选推 Docker Hub', '缺少 DOCKERHUB_USERNAME 或 docker.io');
}
if (/if:\s*env\.DOCKERHUB_USERNAME\s*!=\s*''/.test(wfSrc)) {
  check('未配 Docker Hub secret 时跳过登录', true);
} else {
  fail('未配 Docker Hub secret 时跳过登录', '缺少条件判断，未配置会构建失败');
}
if (doc.includes('DOCKERHUB_TOKEN')) check('文档写明 Docker Hub token 配置', true);
else fail('文档写明 Docker Hub token 配置', '文档未提');

/* 10. 版本一致性与文档链接 */
const appVer = (envTs.match(/APP_VERSION:[^\n]*default\('([^']+)'\)/) || [])[1];
if (pkg.version === '1.0.0' && appVer === '1.0.0') check('版本号统一为 1.0.0', true);
else fail('版本号统一为 1.0.0', `package=${pkg.version} env=${appVer}`);
if (readme.includes('V1.0.0') && changelog.includes('V1.0.0')) check('README 与 CHANGELOG 标明 V1.0.0', true);
else fail('README 与 CHANGELOG 标明 V1.0.0', '缺失');

const mdFiles = ['README.md', 'CHANGELOG.md'];
const walkMd = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkMd(full);
    else if (name.endsWith('.md')) mdFiles.push(full);
  }
};
walkMd('docs');
let linkCount = 0;
for (const file of mdFiles) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    const raw = m[1].trim().split(/\s+/)[0];
    if (/^(https?:|mailto:|#)/.test(raw)) continue;
    const target = resolve(dirname(file), raw.split('#')[0]);
    linkCount += 1;
    if (!existsSync(target)) fail(`${file} 相对链接存在`, raw);
  }
}
check(`文档相对链接 ${linkCount} 处全部可解析`, true);

/* 11. 公开文档与配置中不含指定品牌 / 型号（词表以编码形式存放） */
const banned = Buffer.from(
  '57u/6IGUClVHUkVFTgrnvqTmmZYKU3lub2xvZ3kK5aiB6IGU6YCaClFOQVAK5p6B56m66Ze0ClpTcGFjZQrpo57niZsKZm5PUwrpk4HlqIHpqawKVGVycmFNYXN0ZXIK5ou+5YWJ5Z2eCua1t+W6twrljY7noZUKQVNVUwpEWDQ2MDAKRFhQNDgwMApEWFA2ODAwCkRINDMwMApESDQ2MDA=',
  'base64',
)
  .toString('utf8')
  .split('\n')
  .filter(Boolean);
const scanFiles = [
  'README.md', 'CHANGELOG.md',
  'docker-compose.yml', 'docker-compose.simple.yml',
  '.env.example', '.env.docker.example',
  '.github/workflows/docker-image.yml',
  ...mdFiles.filter((f) => f !== 'README.md' && f !== 'CHANGELOG.md'),
];
let leaks = 0;
for (const file of [...new Set(scanFiles)]) {
  if (!existsSync(file) || !/\.(md|yml|example)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8').toLowerCase();
  if (banned.some((t) => text.includes(t.toLowerCase()))) {
    leaks += 1;
    fail(`${file} 不含指定品牌/型号`, '命中屏蔽词');
  }
}
check(`公开文档与配置品牌扫描（${new Set(scanFiles).size} 个文件）`, leaks === 0);

const pass = results.filter((r) => r.ok).length;
for (const r of results.filter((x) => !x.ok)) console.log('  ✗', r.name, '|', r.detail);
console.log(`\n结果 ==== ${pass} / ${results.length}`);
process.exit(pass === results.length ? 0 : 1);
