// The native project is generated from the pinned Capacitor template.
import { copyFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mobile = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const cap = require.resolve('@capacitor/cli/bin/capacitor');
if (process.platform !== 'darwin') throw new Error('iOS preparation requires macOS, Xcode and CocoaPods.');
execFileSync('npm', ['run', 'build'], { cwd: mobile, stdio: 'inherit' });
const hasProject = existsSync(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url));
const command = hasProject ? ['sync', 'ios'] : ['add', 'ios', '--packagemanager', 'CocoaPods'];
execFileSync(process.execPath, [cap, ...command], { cwd: mobile, stdio: 'inherit' });
const asset = (relative) => new URL(relative, import.meta.url);
copyFileSync(asset('../../desktop/src-tauri/icons/ios/AppIcon-512@2x.png'),
  asset('../ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'));
copyFileSync(asset('../ios-assets/LaunchScreen.storyboard'), asset('../ios/App/App/Base.lproj/LaunchScreen.storyboard'));
