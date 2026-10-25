import { generateSecret, generateURI } from 'otplib';
import { crypto as otpCrypto } from '@otplib/plugin-crypto-web';
import { base32 } from '@otplib/plugin-base32-scure';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { verifyTotp } from '../functions/_shared/admin.js';

// Run manually in a private terminal. Never invoke this script from CI or tests.
if (!stdin.isTTY || !stdout.isTTY) {
  console.error('개인용 대화형 터미널에서 직접 실행해 주세요. 리다이렉션은 허용하지 않아요.');
  process.exitCode = 1;
} else {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) stdout.write(chunk, encoding);
      callback();
    }
  });
  const rl = createInterface({ input: stdin, output, terminal: true, historySize: 0 });
  try {
    stdout.write('화면 공유·터미널 녹화·로그 수집을 끄세요. 키와 URI를 스크린샷·복사하지 마세요.\n');
    const secret = generateSecret({ length: 20, crypto: otpCrypto, base32 });
    const uri = generateURI({ issuer: 'jihs-lostnfound', label: 'admin', secret,
      algorithm: 'sha1', digits: 6, period: 30 });
    stdout.write(`발급자: jihs-lostnfound\n계정: admin\n인증 앱에 직접 입력할 base32 키: ${secret}\nURI: ${uri}\n`);
    stdout.write('인증 앱의 6자리 코드 (입력은 표시되지 않음): ');
    muted = true;
    const code = await rl.question('');
    muted = false;
    stdout.write('\n');
    const valid = await verifyTotp(secret, code, Date.now()) !== null;
    stdout.write(valid ? '인증 앱 연결을 확인했어요.\n' : '코드가 일치하지 않아요. 등록 전에 다시 확인하세요.\n');
    if (!valid) process.exitCode = 1;
    stdout.write('등록 명령: npx wrangler pages secret put ADMIN_TOTP_SECRET --project-name <프로젝트명>\n');
    stdout.write('시크릿은 대화형 입력으로 등록하고 명령 인자로 넣지 마세요.\n');
    stdout.write('터미널 기록·스크롤백을 지우세요. 스크린샷·복사 금지. 인증 앱을 두 기기에 등록하는 것을 권장하며 비밀번호 관리자에 안전하게 백업하세요.\n');
    stdout.write('이 스크립트는 파일이나 로그를 저장하지 않지만 터미널 앱의 기록은 직접 지워야 해요.\n');
  } catch {
    muted = false;
    stdout.write('\n설정을 마치지 못했어요. 터미널 기록을 지우고 개인 터미널에서 다시 실행하세요.\n');
    process.exitCode = 1;
  } finally {
    rl.close();
  }
}
