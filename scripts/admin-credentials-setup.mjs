import { generateSecret } from 'otplib';
import { crypto as otpCrypto } from '@otplib/plugin-crypto-web';
import { base32 } from '@otplib/plugin-base32-scure';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { verifyTotp } from '../functions/_shared/admin.js';
import { additionalAdminNames } from './lib/admin-credential-policy.mjs';

// Operator-only tool. Never run from an agent, CI, a test, or redirected I/O.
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
    stdout.write('추가 관리자용 토큰·TOTP 준비 도구예요. 이 실행만으로 서비스 계정을 만들지는 않아요.\n');
    stdout.write('화면 공유·터미널 녹화·로그 수집을 끄세요. 출력값을 채팅·Git·문서에 남기지 마세요.\n');
    stdout.write('기존 관리자 시크릿·세션 키·DB를 읽거나 바꾸지 않고 자동 등록도 하지 않아요.\n');
    stdout.write('이미 발급한 사람과 겹치지 않는 새 ID를 사용해 주세요. 실행할 때마다 새 값이 나와요.\n');
    const id = (await rl.question('새 관리자 ID (소문자 영문·숫자 3~32자, admin 제외): ')).trim();
    let names;
    try {
      names = additionalAdminNames(id);
    } catch {
      stdout.write('ID 형식이 올바르지 않거나 기존 관리자 ID예요. 아무 값도 발급하지 않았어요.\n');
      process.exitCode = 1;
    }
    if (names) {
      const confirmation = await rl.question(`새로 발급할 ID ${names.adminId}를 한 번 더 입력해 주세요: `);
      if (confirmation !== names.adminId) {
        stdout.write('확인이 일치하지 않아 발급을 취소했어요.\n');
        process.exitCode = 1;
      } else {
        const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
        const token = Buffer.from(tokenBytes).toString('base64url');
        tokenBytes.fill(0);
        const secret = generateSecret({ length: 20, crypto: otpCrypto, base32 });
        stdout.write(`\n관리자 ID: ${names.adminId}\n`);
        stdout.write(`개인 토큰 보관명: ${names.tokenName}\n개인 토큰: ${token}\n`);
        stdout.write(`TOTP 키 보관명: ${names.totpName}\nTOTP Base32 키: ${secret}\n`);
        stdout.write(`인증 앱 발급자: jihs-lostnfound\n인증 앱 계정명: ${names.adminId}\n`);
        stdout.write('종류 TOTP, SHA-1, 6자리, 30초로 설정하고 Base32 키를 직접 입력해 주세요.\n');

        let verified = false;
        for (let attempt = 0; attempt < 3 && !verified; attempt++) {
          stdout.write('인증 앱의 6자리 코드 (입력은 표시되지 않음): ');
          muted = true;
          let code;
          try {
            code = await rl.question('');
          } finally {
            muted = false;
          }
          stdout.write('\n');
          verified = await verifyTotp(secret, code, Date.now()) !== null;
          code = '';
          if (!verified && attempt < 2) {
            stdout.write('일치하지 않아요. 앱 설정과 자동 시간을 확인하고 다음 코드로 다시 입력해 주세요.\n');
          }
        }
        if (verified) {
          stdout.write('새 키와 인증 앱의 연결을 확인했어요. 실제 서비스 로그인 검증은 아직 아니에요.\n');
          stdout.write('해당 관리자 본인의 두 기기에 등록하고 ID·토큰·키를 비밀번호 관리자에 안전하게 보관해 주세요.\n');
          stdout.write('운영자가 개인별 이름으로 Production Secret을 추가한 뒤 관리자 화면의 새로 등록에서 ID·비밀번호를 설정해요.\n');
        } else {
          stdout.write('앱 연결을 확인하지 못했어요. 이 값은 서비스에 등록하지 마세요.\n');
          process.exitCode = 1;
        }
        stdout.write('기존 ADMIN_TOKEN·ADMIN_TOTP_SECRET·ADMIN_SESSION_SECRET은 교체하지 마세요.\n');
      }
    }
  } catch {
    muted = false;
    // Do not print library errors, causes, credentials, or the entered code.
    stdout.write('\n준비를 마치지 못했어요. 출력된 새 값은 등록하지 말고 터미널 기록을 정리해 주세요.\n');
    process.exitCode = 1;
  } finally {
    muted = false;
    rl.close();
    stdout.write('파일 저장·원격 등록은 하지 않았어요. 터미널 앱의 기록·스크롤백은 직접 지워 주세요.\n');
  }
}
