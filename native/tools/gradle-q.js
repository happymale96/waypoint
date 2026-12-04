// usage: node native/tools/gradle-q.js <logfile> <gradle args...>
// Runs native/android/gradlew.bat by its full path under cmd; output goes to the log file, never a pipe.
// The toolchain (JDK 21, Android SDK) is the one in ~/android-toolchain; nothing is installed.
'use strict';
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const T = path.join(os.homedir(), 'android-toolchain');
const PROJ = path.resolve(__dirname, '..', 'android');
const GRADLEW = path.join(PROJ, 'gradlew.bat');
const env = Object.assign({}, process.env, { JAVA_HOME: path.join(T, 'jdk-21'), ANDROID_HOME: path.join(T, 'sdk'), ANDROID_SDK_ROOT: path.join(T, 'sdk') });
const [log, ...args] = process.argv.slice(2);
if (!log || !args.length) { console.error('usage: node gradle-q.js <logfile> <gradle args...>'); process.exit(2); }
const fd = fs.openSync(log, 'w');
const t0 = Date.now();
const r = cp.spawnSync('cmd.exe', ['/d', '/c', '"' + GRADLEW + '" ' + args.join(' ')], { cwd: PROJ, env, stdio: ['ignore', fd, fd], timeout: 25 * 60000, windowsVerbatimArguments: true });
fs.closeSync(fd);
console.log('gradle ' + args.join(' ') + ' exit ' + r.status + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s');
process.exit(r.status === 0 ? 0 : 1);
