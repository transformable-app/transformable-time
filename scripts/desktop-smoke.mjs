import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import electron from 'electron';
import { createServer } from 'node:http';
const exec = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), 'transformable-time-desktop-'));
const root = join(directory, 'projects'),
  repo = join(root, 'sample-project');
await mkdir(repo, { recursive: true });
const git = (...args) => exec('git', ['-C', repo, ...args]);
await git('init', '-b', 'main');
await git('config', 'user.name', 'Desktop Test');
await git('config', 'user.email', 'test@example.invalid');
await mkdir(join(repo, 'src'), { recursive: true });
await writeFile(join(repo, 'src', 'home.tsx'), 'export const Home = () => "A useful project";');
await writeFile(join(repo, 'package.json'), '{"name":"sample"}');
await git('add', '.');
await git('commit', '-m', 'Build the project dashboard');
await writeFile(join(repo, 'src', 'contributor.ts'), 'export const contributor = "other";');
await git('add', '.');
await exec('git', ['-C', repo, 'commit', '-m', 'Add contributor feature'], {
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'Other Contributor',
    GIT_AUTHOR_EMAIL: 'other@example.invalid',
  },
});
const kimaiEntries = [];
const authModes = new Set();
const kimai = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const bearer = request.headers.authorization === 'Bearer desktop-smoke-token';
  const legacy =
    request.headers['x-auth-user'] === 'desktop-test' &&
    request.headers['x-auth-token'] === 'desktop-smoke-token';
  response.setHeader('Content-Type', 'application/json');
  const send = (value) => response.end(JSON.stringify(value));
  if (!bearer && !legacy) {
    response.statusCode = 401;
    send({ message: 'Unauthorized' });
    return;
  }
  authModes.add(bearer ? 'bearer' : 'legacy');
  const path = url.pathname.replace('/kimai/api/', '');
  if (path === 'users/me')
    return send({
      id: 7,
      username: 'Desktop tester',
      preferences: [{ name: 'timezone', value: 'America/New_York' }],
    });
  if (path === 'customers')
    return send([
      { id: 1, name: 'Smoke client', visible: true },
      { id: 8, name: 'Other client', visible: true },
    ]);
  if (path === 'projects')
    return send([
      { id: 2, name: 'Smoke project', customer: 1, visible: true },
      { id: 8, name: 'Archive', customer: 8, visible: true },
    ]);
  if (path === 'activities')
    return send([
      { id: 3, name: 'Dev', project: null, visible: true },
      { id: 4, name: 'Testing', project: 2, visible: true },
      { id: 5, name: 'Bug fixes', project: null, visible: true },
      { id: 6, name: 'Documentation', project: 99, visible: true },
    ]);
  if (path === 'timesheets' && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    const entry = {
      ...payload,
      id: kimaiEntries.length + 100,
      user: 7,
      begin: payload.begin + '-05:00',
      end: payload.end + '-05:00',
    };
    kimaiEntries.push(entry);
    return send(entry);
  }
  if (path === 'timesheets')
    return send(
      kimaiEntries.filter((e) => e.description.includes(url.searchParams.get('term') ?? '')),
    );
  response.statusCode = 404;
  send({ message: 'Unknown endpoint' });
});
await new Promise((resolve) => kimai.listen(0, '127.0.0.1', resolve));
const kimaiBaseUrl = `http://127.0.0.1:${kimai.address().port}/kimai`;
await writeFile(join(directory, 'fixture.json'), JSON.stringify({ root, kimaiBaseUrl }));
const packaged = process.argv[2];
const executable = packaged || electron;
const args = [...(packaged ? [] : ['.']), `--smoke-test=${directory}`, '--smoke-workflows'];
console.log('Desktop smoke data:', directory);
const child = spawn(executable, args, {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
});
const timer = setTimeout(() => {
  child.kill();
  process.exitCode = 1;
}, 90000);
child.on('exit', async (code) => {
  clearTimeout(timer);
  kimai.close();
  if (code !== 0) {
    process.exitCode = code ?? 1;
    return;
  }
  try {
    if (kimaiEntries.length !== 1 || authModes.size !== 2)
      throw new Error(
        'Kimai desktop workflow did not export exactly once through both authentication modes.',
      );
    const sharedArgs = [...(packaged ? [] : ['.']), `--smoke-test=${directory}`];
    const manual = await exec(executable, [...sharedArgs, '--headless-scan'], { timeout: 30000 });
    const result = JSON.parse(manual.stdout.trim().split('\n').at(-1));
    if (result.status !== 'complete' || result.count !== 0)
      throw new Error('Headless scan duplicated work or failed.');
    const scheduled = await exec(executable, [...sharedArgs, '--headless-scan', '--scheduled'], {
      timeout: 30000,
    });
    if (JSON.parse(scheduled.stdout.trim().split('\n').at(-1)) !== null)
      throw new Error('Disabled schedule performed a scan.');
    console.log(
      'HEADLESS WORKFLOWS',
      JSON.stringify({
        manualStatus: result.status,
        newTasks: result.count,
        disabledSchedule: 'skipped',
      }),
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});
