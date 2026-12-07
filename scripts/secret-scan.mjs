#!/usr/bin/env node
// 追跡ファイルの秘密情報スキャン（決定的・ネットワーク不要）。
// - 高信頼パターン（クラウド鍵、秘密鍵、認証情報付きDB URL）は全ファイル
// - 汎用の代入パターンはテスト・ドキュメント・サンプルを除外
// - .env がGit管理されていたら即失敗
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

const highConfidence = [
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'GitHub fine-grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { name: 'private key', re: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: 'OpenAI-style key', re: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { name: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  {
    name: 'DB URL with credentials',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s/@]+:[^@\s]+@/,
  },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
];

const genericAssignment = {
  name: 'secret-like assignment',
  re: /\b(?:api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*['"`][A-Za-z0-9!@#$%^&*()_+-]{16,}['"`]/i,
};

const allowlist = [
  'test-password',
  'test-session-secret',
  'dev-only-session-secret',
  'example',
  'placeholder',
  'changeme',
  'your-',
  'xxxx',
  'REPLACE_WITH',
  '<',
];

const skipFiles = [
  /(^|\/)pnpm-lock\.yaml$/,
  /^docs\/source\//,
  /^docs\/design\/ui-mockup\.html$/,
  /(^|\/)\.env\.example$/,
];
const genericSkip = [/^tests\//, /^docs\//, /(^|\/)\.env\.example$/, /(^|\/)README\.md$/];

const envTracked = files.filter((file) => /(^|\/)\.env$/.test(file));
let findings = 0;

function allowed(line) {
  return allowlist.some((token) => line.toLowerCase().includes(token.toLowerCase()));
}

for (const file of files) {
  if (skipFiles.some((re) => re.test(file))) continue;
  let size;
  try {
    size = statSync(file).size;
  } catch {
    continue;
  }
  if (size > 1_500_000) continue;
  let content;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (content.includes('\u0000')) continue;
  const lines = content.split('\n');
  lines.forEach((line, index) => {
    for (const pattern of highConfidence) {
      if (pattern.re.test(line) && !allowed(line)) {
        findings += 1;
        console.error(`${file}:${index + 1}: ${pattern.name}`);
      }
    }
    if (
      !genericSkip.some((re) => re.test(file)) &&
      genericAssignment.re.test(line) &&
      !allowed(line)
    ) {
      findings += 1;
      console.error(`${file}:${index + 1}: ${genericAssignment.name}`);
    }
  });
}

if (envTracked.length > 0) {
  findings += envTracked.length;
  for (const file of envTracked) console.error(`tracked secret file: ${file}`);
}

if (findings > 0) {
  console.error(`secret scan FAILED: ${findings} finding(s)`);
  process.exit(1);
}
console.log(`secret scan OK: ${files.length} tracked files`);
