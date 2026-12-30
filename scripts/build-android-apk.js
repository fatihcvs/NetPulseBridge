'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(PROJECT_ROOT, 'android');
const RELEASE_DIR = path.join(PROJECT_ROOT, 'release');
const AAR_PATH = path.join(ANDROID_DIR, 'app', 'libs', 'hev-socks5-tunnel.aar');

function findJdk17() {
  const base = 'D:\\Tools\\jdk17';
  if (fs.existsSync(base)) {
    const sub = fs.readdirSync(base, { withFileTypes: true }).find((e) => e.isDirectory());
    if (sub) return path.join(base, sub.name);
  }
  return process.env.JAVA_HOME || null;
}

function main() {
  const jdkHome = findJdk17();
  const gradleBat = 'D:\\Tools\\gradle\\gradle-8.10.2\\bin\\gradle.bat';
  const androidSdk = 'D:\\Tools\\AndroidSdk';

  if (!jdkHome || !fs.existsSync(path.join(jdkHome, 'bin', 'java.exe'))) {
    throw new Error('JDK 17 bulunamadı (D:\\Tools\\jdk17).');
  }
  if (!fs.existsSync(gradleBat)) {
    throw new Error('Gradle 8.10.2 bulunamadı (D:\\Tools\\gradle\\gradle-8.10.2).');
  }
  if (!fs.existsSync(androidSdk)) {
    throw new Error('Android SDK bulunamadı (D:\\Tools\\AndroidSdk).');
  }
  if (!fs.existsSync(AAR_PATH)) {
    throw new Error(`hev-socks5-tunnel.aar eksik: ${AAR_PATH}`);
  }

  fs.mkdirSync('D:\\Tools\\.tmp', { recursive: true });
  fs.mkdirSync('D:\\Tools\\.gradle', { recursive: true });
  fs.mkdirSync('D:\\Tools\\.android', { recursive: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  console.log('JDK_HOME:', jdkHome);
  console.log('Building signed Android release APK...');

  execFileSync('cmd.exe', ['/c', gradleBat, ':app:assembleRelease', '--no-daemon', '--stacktrace'], {
    cwd: ANDROID_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      JAVA_HOME: jdkHome,
      ANDROID_HOME: androidSdk,
      ANDROID_SDK_ROOT: androidSdk,
      ANDROID_USER_HOME: 'D:\\Tools\\.android',
      GRADLE_USER_HOME: 'D:\\Tools\\.gradle',
      TEMP: 'D:\\Tools\\.tmp',
      TMP: 'D:\\Tools\\.tmp'
    }
  });

  const gradleText = fs.readFileSync(path.join(ANDROID_DIR, 'app', 'build.gradle.kts'), 'utf8');
  const verMatch = gradleText.match(/versionName\s*=\s*"([^"]+)"/);
  const versionName = verMatch ? verMatch[1] : '1.0.0';
  const builtApk = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!fs.existsSync(builtApk)) {
    throw new Error(`APK üretilmedi: ${builtApk}`);
  }
  const outApk = path.join(RELEASE_DIR, `NetPulse-Bridge-Android-${versionName}.apk`);
  fs.copyFileSync(builtApk, outApk);
  const sizeMb = (fs.statSync(outApk).size / (1024 * 1024)).toFixed(2);
  console.log(`APK_READY: ${outApk} (${sizeMb} MB)`);
}

main();
