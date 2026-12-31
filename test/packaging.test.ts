import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { relaxCspForDev } from '../scripts/viteDevCsp';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(root + path, 'utf-8');

interface Job {
  'continue-on-error'?: boolean;
  needs?: string | string[];
  uses?: string;
  if?: string;
  steps?: { run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }[];
  permissions?: Record<string, string>;
}
interface Workflow {
  on: { push?: { tags?: string[] }; workflow_call?: unknown };
  jobs: Record<string, Job>;
}
const workflow = (name: string) => load(read(`.github/workflows/${name}`)) as Workflow;

describe('workflows', () => {
  it('publish nothing on a tag before the checks passed', () => {
    const released = readdirSync(`${root}.github/workflows`).filter((f) => workflow(f).on.push?.tags);
    expect(released).toEqual(['release.yml']);

    const { checks, ...publishing } = workflow('release.yml').jobs;
    expect(checks?.uses).toBe('./.github/workflows/ci.yml');
    expect(workflow('ci.yml').on).toHaveProperty('workflow_call');
    expect(Object.keys(publishing).length).toBeGreaterThan(0);
    for (const job of Object.values(publishing)) {
      expect([job.needs].flat()).toContain('checks');
      // A condition such as always() would override the dependency.
      expect(job.if).toBeUndefined();
    }
  });

  const files = ['ci.yml', 'release.yml'];
  const stepsOf = (job: Job) => job.steps ?? [];

  it('run actions only at a fixed commit, with the version next to it', () => {
    for (const file of files) {
      const uses = read(`.github/workflows/${file}`).match(/uses: .*/g) ?? [];
      for (const line of uses.filter((l) => !l.includes('./.github/'))) {
        expect(line, file).toMatch(/^uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
      }
    }
  });

  it('keep secrets and write access away from the code of others', () => {
    for (const file of files) {
      for (const [name, job] of Object.entries(workflow(file).jobs)) {
        for (const step of stepsOf(job)) {
          if (step.uses?.startsWith('actions/checkout@')) {
            expect(step.with?.['persist-credentials'], name).toBe(false);
          }
        }
        const runsForeignCode = stepsOf(job).some(
          (step) => /pnpm|gradlew|npm /.test(step.run ?? '') || (step.uses && !step.uses.startsWith('actions/')),
        );
        const isTrusted =
          JSON.stringify(job).includes('secrets.') || Object.values(job.permissions ?? {}).includes('write');
        expect(runsForeignCode && isTrusted, `${file}: ${name}`).toBe(false);
      }
    }
  });

  it('use Gradle only with the published checksums', () => {
    const wrapper = 'apps/mobile/android/gradle/wrapper/gradle-wrapper';
    const properties = read(`${wrapper}.properties`);
    // From https://gradle.org/release-checksums/. Both change with the Gradle version.
    expect(properties).toContain('gradle-9.9.4-all.zip');
    expect(properties).toContain(
      'distributionSha256Sum=69da9326e9172e435e986b750a438985ebd0b5ba2b908150f4e04b3be18f15d1',
    );
    expect(createHash('sha256').update(readFileSync(`${root}${wrapper}.jar`)).digest('hex')).toBe(
      '621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8',
    );
  });

  it('build every release artifact in CI', () => {
    const commands = Object.values(workflow('ci.yml').jobs)
      .flatMap((job) => job.steps ?? [])
      .map((step) => step.run ?? '')
      .join('\n');
    for (const command of [
      'pnpm build',
      'pnpm --filter @notes-app/desktop package',
      'pnpm --filter @notes-app/desktop package --mac',
      'pnpm --filter @notes-app/mobile build',
      'assembleDebug',
      'docker build server',
    ]) {
      expect(commands).toContain(command);
    }
  });

  it('attach the packages of all platforms to the release', () => {
    const { jobs } = workflow('release.yml');
    const uploads = Object.entries(jobs)
      .filter(([, job]) => stepsOf(job).some((step) => String(step.with?.['name']).startsWith('release-')))
      .map(([name]) => name);
    expect(uploads).toEqual(['build-desktop', 'build-macos', 'sign-android']);
    expect(jobs['publish']?.needs).toEqual(expect.arrayContaining(uploads));
  });

  it('let no check fail silently', () => {
    for (const [name, job] of Object.entries(workflow('ci.yml').jobs)) {
      expect(job['continue-on-error'], name).toBeUndefined();
      expect(job.if, name).toBeUndefined();
    }
  });

  it('give every artifact the version of the tag', () => {
    const release = read('.github/workflows/release.yml');
    const gradle = read('apps/mobile/android/app/build.gradle');
    for (const name of ['ANDROID_VERSION_CODE', 'ANDROID_VERSION_NAME']) {
      expect(release).toContain(name + ': ${{ needs.version.outputs.');
      expect(gradle).toContain(`System.getenv("${name}")`);
    }
    expect(release).toContain('-c.extraMetadata.version="${GITHUB_REF_NAME#v}"');
    expect(release).toContain('--build-arg VERSION=');
    expect(read('server/Dockerfile')).toContain('ARG VERSION');
  });
});

describe('desktop package', () => {
  const pkg = JSON.parse(read('apps/desktop/package.json')) as {
    dependencies: Record<string, string>;
    desktopName: string;
    build: {
      fileAssociations?: { ext: string; mimeType: string }[];
      linux: { executableName: string; icon: string };
      deb: { depends: string[]; afterInstall: string };
      appImage?: { executableArgs?: string[] };
    };
  };

  it('installs under a plain name with icons in the sizes that desktops look for', () => {
    const { executableName, icon } = pkg.build.linux;
    expect(executableName).toBe('notes-app');
    // Windows are matched to the launcher entry by this name.
    expect(pkg.desktopName).toBe(`${executableName}.desktop`);
    for (const size of [16, 32, 48, 64, 128, 256, 512]) {
      const png = readFileSync(`${root}apps/desktop/${icon}/${size}x${size}.png`);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
    }
  });

  it('declares the libraries it does not start without and handles restricted namespaces', () => {
    expect(pkg.build.deb.depends).toEqual(expect.arrayContaining(['libgtk-3-0', 'libgbm1']));
    // Ubuntu 24.04 renamed ALSA; "libasound2" alone lets apt pick an OSS stand-in the app cannot start with.
    expect(pkg.build.deb.depends).toContain('libasound2t64 | libasound2');
    expect(read(`apps/desktop/${pkg.build.deb.afterInstall}`)).toContain('apparmor_restrict_unprivileged_userns');
  });

  it('does not switch off the sandbox in the menu entry of the AppImage', () => {
    // electron-builder adds --no-sandbox there unless the arguments are given. AppRun still adds
    // it on systems that cannot run the sandbox.
    expect(pkg.build.appImage?.executableArgs).toEqual([]);
  });

  it('is registered for Markdown files', () => {
    expect(pkg.build.fileAssociations).toMatchObject([{ ext: 'md', mimeType: 'text/markdown' }]);
  });

  it('ships no unused dependency', () => {
    const sources = ['apps/desktop/src/main', 'apps/desktop/src/main/ipc', 'apps/desktop/src/preload', 'apps/desktop/src/renderer']
      .flatMap((dir) =>
        readdirSync(root + dir)
          .filter((f) => /\.tsx?$/.test(f))
          .map((f) => read(`${dir}/${f}`)),
      )
      .join('\n');
    for (const name of Object.keys(pkg.dependencies)) {
      expect(sources, name).toMatch(new RegExp(`from '${name}[/']`));
    }
  });
});

describe('content security policy', () => {
  const directives = (html: string) => {
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
    return new Map(
      policy
        .split(';')
        .map((d) => d.trim().split(/\s+/))
        .map(([name, ...values]) => [name, values]),
    );
  };
  const desktop = read('apps/desktop/src/renderer/index.html');
  const mobile = read('apps/mobile/index.html');

  it.each([
    ['desktop', desktop],
    ['mobile', mobile],
  ])('%s: allows own scripts only and images from the vault and the web', (_name, html) => {
    const csp = directives(html);
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('script-src')).toEqual(["'self'"]);
    expect(csp.get('img-src')).toEqual(expect.arrayContaining(['blob:', 'data:', 'https:', 'http:']));
    // Scripts before the policy would not be covered by it.
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'));
  });

  it('lets mobile reach any configured sync server', () => {
    expect(directives(mobile).get('connect-src')).toEqual(["'self'", 'https:', 'http:']);
    expect(directives(desktop).get('connect-src')).toEqual(["'self'"]);
  });

  it.each([desktop, mobile])('is relaxed for the dev server only as far as needed', (html) => {
    const dev = directives(relaxCspForDev(html));
    expect(dev.get('script-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(dev.get('connect-src')).toContain('ws:');
  });
});

describe('Android launcher icons', () => {
  const res = 'apps/mobile/android/app/src/main/res';

  it.each([
    ['mdpi', 1],
    ['hdpi', 1.5],
    ['xhdpi', 2],
    ['xxhdpi', 3],
    ['xxxhdpi', 4],
  ])('has the %s sizes', (density, scale) => {
    for (const [name, dp] of [
      ['ic_launcher', 48],
      ['ic_launcher_round', 48],
      ['ic_launcher_foreground', 108],
    ] as const) {
      const png = readFileSync(`${root}${res}/mipmap-${density}/${name}.png`);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], name).toEqual([dp * scale, dp * scale]);
    }
  });

  it('are not the Capacitor template', () => {
    expect(read(`${res}/values/ic_launcher_background.xml`)).toContain('#E2CBB0');
    expect(readdirSync(`${root}${res}/drawable`)).not.toContain('ic_launcher_background.xml');
  });
});
