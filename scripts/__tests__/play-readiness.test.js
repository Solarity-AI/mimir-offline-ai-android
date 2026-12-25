// Guards the facts that docs/PLAY.md states about the Android app (issue #39).
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');

const manifest = read('android/app/src/main/AndroidManifest.xml');
const checklist = read('docs/PLAY.md');
const tags = name => manifest.match(new RegExp(`<${name}\\b[^>]*>`, 'g')) || [];
const attribute = (tag, name) =>
  (tag.match(new RegExp(`android:${name}="([^"]+)"`)) || [])[1];
const permissions = tags('uses-permission').filter(
  tag => !tag.includes('tools:node="remove"'),
);

describe('Play readiness', () => {
  it('asks for no storage permission above Android 9', () => {
    const storage = permissions.filter(tag =>
      /EXTERNAL_STORAGE|READ_MEDIA_/.test(tag),
    );
    expect(storage.map(tag => attribute(tag, 'name')).sort()).toEqual([
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ]);
    for (const tag of storage) {
      expect(attribute(tag, 'maxSdkVersion')).toBe('28');
    }
  });

  it('explains every declared permission in the checklist', () => {
    for (const tag of permissions) {
      const name = attribute(tag, 'name').replace('android.permission.', '');
      expect(checklist).toContain(`\`${name}\``);
    }
  });

  it('explains every foreground service, each with its type permission', () => {
    const services = tags('service').filter(tag =>
      attribute(tag, 'foregroundServiceType'),
    );
    expect(services.length).toBeGreaterThan(0);
    const declared = permissions.map(tag => attribute(tag, 'name'));
    expect(declared).toContain('android.permission.FOREGROUND_SERVICE');
    for (const tag of services) {
      const type = attribute(tag, 'foregroundServiceType');
      const name = attribute(tag, 'name').split('.').pop();
      expect(checklist).toContain(`| \`${name}\` | \`${type}\` |`);
      const permission = `FOREGROUND_SERVICE_${type
        .replace(/[A-Z]/g, letter => `_${letter}`)
        .toUpperCase()}`;
      // Android's shortService uses only the base permission (see PLAY.md).
      if (type === 'shortService') {
        expect(name).toBe('AnswerService');
        expect(attribute(tag, 'exported')).toBe('false');
        expect(attribute(tag, 'stopWithTask')).toBe('true');
        expect(declared).not.toContain(`android.permission.${permission}`);
      } else {
        expect(declared).toContain(`android.permission.${permission}`);
      }
    }
  });

  it('keeps local replies on a short service with a wake lock', () => {
    const service = tags('service').find(
      tag => attribute(tag, 'name') === '.AnswerService',
    );
    expect(attribute(service, 'foregroundServiceType')).toBe('shortService');
    expect(permissions.map(tag => attribute(tag, 'name'))).toContain(
      'android.permission.WAKE_LOCK',
    );
  });

  it('bundles no model weights', () => {
    const weights = execFileSync('git', ['ls-files'], {
      cwd: ROOT,
      encoding: 'utf-8',
    })
      .split('\n')
      .filter(file =>
        /\.(gguf|ggml|onnx|ort|tflite|safetensors|pt|pth)$|ggml-.*\.bin$/i.test(
          file,
        ),
      );
    expect(weights).toEqual([]);
  });
});
