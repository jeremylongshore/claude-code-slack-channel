import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = import.meta.dir
const node = realpathSync(process.env.CCSC_TEST_NODE ?? Bun.which('node') ?? '')
const docker = Bun.which('docker')
// Official Ubuntu 24.04 linux/amd64 manifest. Provision explicitly before tests;
// no test downloads an image, starts a daemon, or changes host security policy.
const image =
  'docker.io/library/ubuntu@sha256:a2d43bffc46670d7108bb3c0468c67c5557c4c92e83e1e34cbff1322ad1b94dc'
const stem = 'scripts/slack-channel-runtime'
const artifacts = [`${stem}.mjs`, `${stem}.LICENSES.txt`, `${stem}.provenance.json`]
const maxOutput = 1024 * 1024
const deadlineMs = 10000
const uid = process.getuid?.()
const gid = process.getgid?.()
let temporary: string
let imageId: string
const owned = new Map<string, string>()

// This preload exists ONLY in a temporary fixture. Docker's separate network
// namespace also denies external access. The container receives only that
// fixture and a read-only Node binary; no checkout, host HOME or Docker socket.
//
// When the fixture holds socket-events.json (ccsc-wm8), the preload also plays
// Slack's side of Socket Mode in memory: apps.connections.open returns a fake
// wss URL, the WebSocket upgrade completes over a Duplex stream, and the
// scripted envelopes are pushed once the test creates release-events. Without
// that file, apps.connections.open never answers, as before.
const preload = String.raw`
const { Duplex, PassThrough } = require('node:stream');
const { syncBuiltinESMExports } = require('node:module');
const fs = require('node:fs');
const crypto = require('node:crypto');
const script = fs.existsSync('/fixture/socket-events.json')
  ? JSON.parse(fs.readFileSync('/fixture/socket-events.json', 'utf8'))
  : null;
// When the fixture holds network-drop, the first chat.postMessage takes the
// network down: the Socket Mode link ends, every later request fails at
// connection level, and timers run at once so the SDK's retries finish. The
// failing requests are real ClientRequests, because Node keeps the
// Authorization header on those.
const realRequest = require('node:https').request;
const dropsNetwork = fs.existsSync('/fixture/network-drop');
let link;
let offline = false;
function dropped(options) {
  if (!offline) {
    offline = true;
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, _delay, ...args) => realSetTimeout(callback, 1, ...args);
    link.push(null);
  }
  return realRequest({
    ...options,
    createConnection: () => {
      const socket = new net.Socket();
      queueMicrotask(() => socket.destroy(new Error('NETWORK_DROPPED ' + options.path)));
      return socket;
    },
  });
}
// Server-to-client frames are unmasked; every scripted payload is under 64 KiB.
function frame(opcode, payload) {
  const length = payload.length;
  const header = length < 126
    ? Buffer.from([0x80 | opcode, length])
    : Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]);
  return Buffer.concat([header, payload]);
}
function upgrade(options, request) {
  const accept = crypto.createHash('sha1')
    .update(options.headers['Sec-WebSocket-Key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  let pending = Buffer.alloc(0);
  const socket = new Duplex({
    read() {},
    // Client frames are masked and may arrive split across writes. Answer
    // pings (Socket Mode drops a link after three unanswered ones) and close
    // frames; ignore everything else, including acks.
    write(chunk, _encoding, callback) {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2) {
        let length = pending[1] & 127;
        let offset = 2;
        if (length === 126) {
          if (pending.length < 4) break;
          length = pending.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (pending.length < 10) break;
          length = Number(pending.readBigUInt64BE(2));
          offset = 10;
        }
        if (pending.length < offset + 4 + length) break;
        const opcode = pending[0] & 15;
        const mask = pending.subarray(offset, offset + 4);
        const payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + length));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        pending = pending.subarray(offset + 4 + length);
        if (opcode === 9) socket.push(frame(10, payload));
        if (opcode === 8) socket.push(frame(8, payload));
      }
      callback();
    },
    final(callback) {
      socket.push(null);
      callback();
    },
  });
  link = socket;
  for (const name of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) socket[name] = () => socket;
  queueMicrotask(() => {
    request.emit('upgrade', {
      statusCode: 101,
      headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-accept': accept },
    }, socket, Buffer.alloc(0));
    socket.push(frame(1, Buffer.from(JSON.stringify({
      type: 'hello', num_connections: 1, connection_info: { app_id: 'A_FIXTURE' }, debug_info: {},
    }))));
    // The test creates release-events after the MCP handshake, so no event
    // can arrive before the client is reading notifications. An envelope with
    // its own release name waits for that file instead.
    const wait = setInterval(() => {
      for (const envelope of [...script]) {
        if (!fs.existsSync('/fixture/' + (envelope.release ?? 'release-events'))) continue;
        script.splice(script.indexOf(envelope), 1);
        socket.push(frame(1, Buffer.from(JSON.stringify(envelope))));
      }
      if (!script.length) clearInterval(wait);
    }, 20);
  });
}
const deny = () => { throw new Error('NETWORK_DENIED'); };
const net = require('node:net');
net.connect = net.createConnection = net.Socket.prototype.connect = deny;
require('node:tls').connect = deny;
require('node:http2').connect = deny;
require('node:dgram').createSocket = deny;
const dns = require('node:dns');
for (const key of Object.keys(dns)) if (/^(lookup|resolve|reverse)/.test(key)) dns[key] = deny;
for (const key of Object.keys(dns.promises)) dns.promises[key] = deny;
globalThis.fetch = deny;
globalThis.WebSocket = class { constructor() { deny(); } };
const child = require('node:child_process');
for (const name of ['exec','execSync','execFile','execFileSync','spawn','spawnSync','fork']) child[name] = deny;
function request(options, callback) {
  if (offline || (dropsNetwork && options.path === '/api/chat.postMessage')) return dropped(options);
  const request = new PassThrough();
  request.setTimeout = () => request;
  request.setHeader = () => request;
  request.getHeader = () => undefined;
  request.removeHeader = () => request;
  request.abort = () => request.destroy();
  const respond = (body) => queueMicrotask(() => {
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = { 'content-type': 'application/json' };
    response.req = request;
    callback(response);
    response.end(JSON.stringify(body));
  });
  request.end = () => {
    if (script && options.host === 'wss-fixture.slack.com') {
      upgrade(options, request);
      return request;
    }
    if (options.hostname !== 'slack.com') deny();
    if (options.path === '/api/apps.connections.open') {
      if (script) respond({ ok: true, url: 'wss://wss-fixture.slack.com/link/?ticket=fixture' });
      return request;
    }
    if (script && options.path === '/api/users.info') {
      respond({ ok: true, user: { id: 'UALLOWED01', name: 'fixture-user' } });
      return request;
    }
    // Enforces Slack's documented limits: 3,000 characters of section text,
    // and 4,000 of chat.update text. The first post releases the clicks.
    if (script && ['/api/chat.postMessage', '/api/chat.update'].includes(options.path)) {
      const form = new URLSearchParams(String(request.read()));
      const update = options.path === '/api/chat.update';
      const text = form.get('text');
      const section = JSON.parse(form.get('blocks'))[0].text.text;
      const ok = section.length <= 3000 && !(update && text.length > 4000);
      fs.appendFileSync('/fixture/posts.jsonl', JSON.stringify({ update, ok, section, text }) + '\n');
      if (!update) fs.writeFileSync('/fixture/release-clicks', '');
      respond(ok ? { ok, ts: '1700000001.000100' } : { ok, error: 'invalid_blocks' });
      return request;
    }
    if (options.path !== '/api/auth.test') deny();
    respond({ ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE' });
    return request;
  };
  return request;
}
for (const name of ['node:http','node:https']) {
  const module = require(name);
  module.request = request;
  module.get = deny;
}
syncBuiltinESMExports();
`

function dockerSync(args: string[]) {
  const result = spawnSync(docker!, args, {
    encoding: 'utf8',
    timeout: deadlineMs,
    killSignal: 'SIGKILL',
    maxBuffer: maxOutput,
  })
  if (result.error || result.status !== 0)
    throw new Error(`docker ${args[0]} failed: ${result.error?.message ?? result.stderr}`)
  return result.stdout
}

function inspectContainer(id: string) {
  return JSON.parse(dockerSync(['container', 'inspect', id]))[0]
}

// Query only this test's unpredictable exact name. Docker errors are failures,
// never mistaken for absence. Remove by inspected ID after checking ownership.
function cleanup(name: string, token: string) {
  const ids = dockerSync([
    'container',
    'ls',
    '--all',
    '--filter',
    `name=^/${name}$`,
    '--format',
    '{{.ID}}',
  ])
    .trim()
    .split('\n')
    .filter(Boolean)
  if (ids.length > 1) throw new Error(`Ambiguous owned container: ${name}`)
  if (ids.length) {
    const details = inspectContainer(ids[0])
    expect(details.Name).toBe(`/${name}`)
    expect(details.Config.Labels['io.intentsolutions.ccsc-runtime-test']).toBe(token)
    dockerSync(['container', 'rm', '--force', details.Id])
  }
  expect(
    dockerSync([
      'container',
      'ls',
      '--all',
      '--filter',
      `name=^/${name}$`,
      '--format',
      '{{.ID}}',
    ]).trim(),
  ).toBe('')
  owned.delete(name)
}

beforeAll(() => {
  if (!docker) throw new Error('Docker is required: no unconfined protocol-test fallback')
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    uid === undefined ||
    gid === undefined ||
    uid === 0
  )
    throw new Error('Isolated protocol tests require Linux amd64 and a non-root user')
  const details = JSON.parse(dockerSync(['image', 'inspect', image]))[0]
  expect(details.Os).toBe('linux')
  expect(details.Architecture).toBe('amd64')
  expect(
    details.RepoDigests.some((ref: string) => ref.endsWith(image.slice(image.indexOf('@')))),
  ).toBe(true)
  imageId = details.Id
  temporary = mkdtempSync(join(tmpdir(), 'ccsc-runtime-'))
})

afterAll(() => {
  const failures: unknown[] = []
  try {
    for (const [name, token] of owned) {
      try {
        cleanup(name, token)
      } catch (error) {
        failures.push(error)
      }
    }
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  }
  if (failures.length) throw new AggregateError(failures, 'Owned container cleanup failed')
})

function fixture(credentials?: string) {
  const dir = mkdtempSync(join(temporary, 'launch '))
  for (const name of ['copied plugin/scripts', 'home', 'state', 'unrelated working directory'])
    mkdirSync(join(dir, name), { recursive: true })
  for (const file of artifacts) cpSync(join(root, file), join(dir, 'copied plugin', file))
  cpSync(join(root, '.mcp.json'), join(dir, 'copied plugin/.mcp.json'))
  writeFileSync(join(dir, 'provider-fixture.cjs'), preload)
  if (credentials !== undefined)
    writeFileSync(join(dir, 'state/.env'), credentials, { mode: 0o600 })
  return dir
}

function createContainer(dir: string, args: string[]) {
  const token = randomUUID()
  const name = `ccsc-runtime-${token}`
  owned.set(name, token)
  try {
    const id = dockerSync([
      'create',
      '--interactive',
      '--pull=never',
      '--platform=linux/amd64',
      '--name',
      name,
      '--label',
      `io.intentsolutions.ccsc-runtime-test=${token}`,
      '--network=none',
      '--pid=',
      '--ipc=private',
      '--user',
      `${uid}:${gid}`,
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--read-only',
      '--memory=256m',
      '--memory-swap=256m',
      '--cpus=1',
      '--pids-limit=64',
      '--ulimit',
      'nofile=256:256',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=16m',
      '--mount',
      `type=bind,source=${node},target=/node,readonly`,
      '--mount',
      `type=bind,source=${dir},target=/fixture`,
      '--env',
      'HOME=/fixture/home',
      '--env',
      'PATH=/nonexistent',
      '--env',
      'SLACK_STATE_DIR=/fixture/state',
      '--workdir',
      '/fixture/unrelated working directory',
      '--entrypoint',
      '/node',
      image,
      '--require',
      '/fixture/provider-fixture.cjs',
      ...args,
    ]).trim()
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    const details = inspectContainer(id)
    expect(details.Name).toBe(`/${name}`)
    expect(details.Config.Labels['io.intentsolutions.ccsc-runtime-test']).toBe(token)
    expect(details.Image).toBe(imageId)
    return { id, name, token }
  } catch (error) {
    cleanup(name, token)
    throw error
  }
}

function target(dir: string) {
  const config = JSON.parse(readFileSync(join(dir, 'copied plugin/.mcp.json'), 'utf8')).mcpServers
    .slack
  expect(config.command).toBe('node')
  expect(config.args).toHaveLength(1)
  return config.args[0].replace('${CLAUDE_PLUGIN_ROOT}', '/fixture/copied plugin')
}

function startCaptured(container: { id: string }) {
  return spawnSync(docker!, ['start', '--attach', '--interactive', container.id], {
    encoding: 'utf8',
    timeout: deadlineMs,
    killSignal: 'SIGKILL',
    maxBuffer: maxOutput,
  })
}

type Session = {
  send: (message: object) => void
  end: () => void
}
type SessionHooks = {
  // Called for each parsed stdout line; a throw fails the session.
  onLine: (line: Record<string, any>, session: Session) => void
  // Called on exit with the remaining stdout and all of stderr.
  onClose: (
    code: number | null,
    signal: NodeJS.Signals | null,
    rest: string,
    stderr: string,
  ) => void
}

// Owns one container from start to removal: a fixed wall deadline, a total
// output cap, line-by-line JSON parsing of stdout, and reaping on every path.
async function runSession(
  dir: string,
  args: string[],
  hooks: SessionHooks,
  wallDeadline = deadlineMs,
) {
  const container = createContainer(dir, args)
  const child = spawn(docker!, ['start', '--attach', '--interactive', container.id], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  const session: Session = {
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    end: () => child.stdin.end(),
  }
  let stdout = ''
  let stderr = ''
  let bytes = 0
  let timer: ReturnType<typeof setTimeout>
  const result = new Promise<void>((accept, reject) => {
    // A fixed wall deadline applies even if output stops midway through a line.
    timer = setTimeout(() => reject(new Error('Isolated protocol deadline exceeded')), wallDeadline)
    child.stderr.on('data', (data: Buffer) => {
      bytes += data.length
      if (bytes > maxOutput) {
        reject(new Error('Isolated protocol output limit exceeded'))
        return
      }
      stderr += data.toString()
    })
    child.stdout.on('data', (data: Buffer) => {
      bytes += data.length
      if (bytes > maxOutput) {
        reject(new Error('Isolated protocol output limit exceeded'))
        return
      }
      stdout += data.toString()
      try {
        while (stdout.includes('\n')) {
          const offset = stdout.indexOf('\n')
          const line = JSON.parse(stdout.slice(0, offset))
          stdout = stdout.slice(offset + 1)
          hooks.onLine(line, session)
        }
      } catch (error) {
        reject(error)
      }
    })
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('close', (code, signal) => {
      try {
        hooks.onClose(code, signal, stdout, stderr)
        accept()
      } catch (error) {
        reject(error)
      }
    })
    session.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'offline-fixture', version: '1' },
      },
    })
  })
  try {
    await result
  } finally {
    clearTimeout(timer!)
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await new Promise<void>((resolve, reject) => {
        const reapTimer = setTimeout(
          () => reject(new Error('Owned Docker client did not exit')),
          3000,
        )
        closed.then(() => {
          clearTimeout(reapTimer)
          resolve()
        })
      })
    } finally {
      cleanup(container.name, container.token)
    }
  }
}

async function runProtocol(dir: string, args: string[], wallDeadline = deadlineMs) {
  const ids: number[] = []
  await runSession(
    dir,
    args,
    {
      onLine: (line, session) => {
        ids.push(line.id)
        if (line.id === 1) {
          expect(line.result.serverInfo).toEqual({ name: 'slack', version: '0.1.0' })
          expect(line.result.capabilities.experimental).toEqual({
            'claude/channel': {},
            'claude/channel/permission': {},
          })
          session.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
          session.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        }
        if (line.id === 2) {
          expect(line.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
            'download_attachment',
            'edit_message',
            'fetch_messages',
            'list_sessions',
            'publish_manifest',
            'react',
            'read_peer_manifests',
            'reply',
          ])
          session.end()
        }
      },
      onClose: (code, signal, rest, stderr) => {
        expect(code, `${signal}: ${stderr}`).toBe(0)
        expect(ids).toEqual([1, 2])
        expect(rest).toBe('')
        expect(stderr).not.toContain('NETWORK_DENIED')
        expect(stderr).toContain('U_FIXTURE')
      },
    },
    wallDeadline,
  )
}

// A Socket Mode envelope carrying one click on a permission prompt button.
function permissionClick(actionId: string) {
  return {
    release: 'release-clicks',
    envelope_id: `env-${actionId}`,
    type: 'interactive',
    accepts_response_payload: false,
    payload: {
      type: 'block_actions',
      user: { id: 'UALLOWED01' },
      channel: { id: 'D0FIXTURE1' },
      message: { ts: '1700000001.000100' },
      actions: [{ action_id: actionId }],
    },
  }
}

// A Socket Mode envelope carrying one direct message.
function directMessage(user: string, text: string, ts: string) {
  return {
    envelope_id: `env-${ts}`,
    type: 'events_api',
    accepts_response_payload: false,
    retry_attempt: 0,
    retry_reason: '',
    payload: {
      type: 'event_callback',
      team_id: 'T_FIXTURE',
      api_app_id: 'A_FIXTURE',
      event_id: `Ev${ts.replace('.', '')}`,
      event_time: 1,
      event: { type: 'message', channel: 'D0FIXTURE1', channel_type: 'im', user, text, ts },
    },
  }
}

describe('copied native command with no provider network or dependency tree', () => {
  test('network preload rejects raw transports and provider-free tools', async () => {
    const dir = fixture()
    const provenance = JSON.parse(
      readFileSync(join(dir, 'copied plugin', `${stem}.provenance.json`), 'utf8'),
    )
    expect(provenance.format).toBe('ccsc-runtime-v1')
    // Consumer integrity binds the shipped artifacts. Full input reproduction
    // belongs to slack-runtime-build.test.ts in the canonical source checkout.
    for (const artifact of [`${stem}.mjs`, `${stem}.LICENSES.txt`])
      expect(
        createHash('sha256')
          .update(readFileSync(join(dir, 'copied plugin', artifact)))
          .digest('hex'),
      ).toBe(provenance.artifacts[artifact])
    const container = createContainer(dir, [
      '-e',
      String.raw`
      const fs = require('node:fs');
      for (const fn of [() => require('node:net').connect(443, 'slack.com'),
        () => require('node:tls').connect(443), () => require('node:dgram').createSocket('udp4'),
        () => require('node:dns').lookup('slack.com'), () => fetch('https://slack.com'),
        () => require('node:child_process').spawn('curl')]) {
        try { fn(); process.exit(2) } catch (error) { if (error.message !== 'NETWORK_DENIED') throw error; }
      }
      const rr = require('node:module').createRequire('/fixture/copied plugin/scripts/slack-channel-runtime.mjs');
      const missing = [];
      for (const name of ['@modelcontextprotocol/sdk/server/index.js', '@slack/web-api', '@slack/socket-mode', 'zod', 'tsx']) {
        try { rr.resolve(name); process.exit(3) }
        catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; missing.push(name); }
      }
      try { fs.writeFileSync('/rootfs-write-probe', 'x'); process.exit(4) }
      catch (error) { if (error.code !== 'EROFS') throw error; }
      if (fs.existsSync('/var/run/docker.sock')) throw Error('Docker socket mounted');
      console.log(JSON.stringify({version:process.version, uid:process.getuid(), gid:process.getgid(),
        net:fs.readlinkSync('/proc/self/ns/net'), pid:fs.readlinkSync('/proc/self/ns/pid'), missing,
        status:fs.readFileSync('/proc/self/status','utf8').split('\n').filter(x=>/^(CapEff|NoNewPrivs):/.test(x))}));
    `,
    ])
    try {
      const result = startCaptured(container)
      expect(result.status, result.error?.message ?? result.stderr).toBe(0)
      const data = JSON.parse(result.stdout)
      expect(data.version).toMatch(/^v(?:20|2[2-9])\./)
      expect(data.uid).toBe(uid)
      expect(data.gid).toBe(gid)
      expect(data.net).not.toBe(readlinkSync('/proc/self/ns/net'))
      expect(data.pid).not.toBe(readlinkSync('/proc/self/ns/pid'))
      expect(data.missing).toHaveLength(5)
      expect(data.status.some((line: string) => /^CapEff:\s+0+$/.test(line))).toBe(true)
      expect(data.status.some((line: string) => /^NoNewPrivs:\s+1$/.test(line))).toBe(true)
      const details = inspectContainer(container.id)
      expect(details.Config.User).toBe(`${uid}:${gid}`)
      expect(details.HostConfig.NetworkMode).toBe('none')
      expect(details.HostConfig.PidMode).toBe('') // Docker's private default; '--pid=private' is invalid.
      expect(details.HostConfig.ReadonlyRootfs).toBe(true)
      expect(details.HostConfig.CapDrop).toEqual(['ALL'])
      expect(details.HostConfig.SecurityOpt).toContain('no-new-privileges')
      expect(details.HostConfig.Memory).toBe(256 * 1024 * 1024)
      expect(details.HostConfig.MemorySwap).toBe(256 * 1024 * 1024)
      expect(details.HostConfig.NanoCpus).toBe(1e9)
      expect(details.HostConfig.PidsLimit).toBe(64)
      expect(
        details.Mounts.map((mount: { Destination: string }) => mount.Destination).sort(),
      ).toEqual(['/fixture', '/node'])
      expect(
        details.Mounts.find((mount: { Destination: string }) => mount.Destination === '/node').RW,
      ).toBe(false)
    } finally {
      cleanup(container.name, container.token)
    }
    // Kill only the owned attach client. Its still-running container must be
    // removed by the same finally path used after protocol/parser failures.
    const idle = createContainer(dir, ['-e', 'setInterval(() => {}, 1000)'])
    try {
      const result = spawnSync(docker!, ['start', '--attach', '--interactive', idle.id], {
        encoding: 'utf8',
        timeout: 500,
        killSignal: 'SIGKILL',
        maxBuffer: maxOutput,
      })
      expect((result.error as NodeJS.ErrnoException | undefined)?.code).toBe('ETIMEDOUT')
    } finally {
      cleanup(idle.name, idle.token)
    }
    await expect(
      runProtocol(dir, ['-e', "process.stdout.write('not-json\\n'); setInterval(() => {}, 1000)"]),
    ).rejects.toBeInstanceOf(SyntaxError)
    await expect(
      runProtocol(dir, ['-e', "process.stdout.write('{'); setInterval(() => {}, 1000)"], 3000),
    ).rejects.toThrow('Isolated protocol deadline exceeded')
    await expect(
      runProtocol(dir, [
        '-e',
        `process.stdout.write('x'.repeat(${maxOutput + 1})); setInterval(() => {}, 1000)`,
      ]),
    ).rejects.toThrow('Isolated protocol output limit exceeded')
  }, 30000)

  for (const [label, credentials, message] of [
    ['missing', undefined, 'No .env found'],
    [
      'malformed bot',
      'SLACK_BOT_TOKEN=invalid\nSLACK_APP_TOKEN=xapp-fixture\n',
      'SLACK_BOT_TOKEN must start',
    ],
    [
      'malformed app',
      'SLACK_BOT_TOKEN=xoxb-fixture\nSLACK_APP_TOKEN=invalid\n',
      'SLACK_APP_TOKEN must start',
    ],
  ] as const) {
    test(`${label} credentials fail through the actual copied entry`, () => {
      const dir = fixture(credentials)
      const container = createContainer(dir, [target(dir)])
      try {
        const result = startCaptured(container)
        expect(result.status, result.error?.message ?? result.stderr).toBe(1)
        expect(result.stderr).toContain(message)
        expect(result.stdout).toBe('')
      } finally {
        cleanup(container.name, container.token)
      }
    }, 20000)
  }

  test('initializes, declares Channels, lists tools and exits on closed stdio', async () => {
    const dir = fixture('SLACK_BOT_TOKEN=xoxb-fixture\nSLACK_APP_TOKEN=xapp-fixture\n')
    await runProtocol(dir, [target(dir)])
  }, 25000)

  // The SDK attaches the axios error to a failed request by default. That error
  // holds the Authorization header and the request body, so logging it printed
  // both. The network drops on the pairing reply: the bridge logs that error,
  // and Node prints the one from the failed Socket Mode reconnect.
  test('a dropped network logs no token and no message text', async () => {
    const dir = fixture('SLACK_BOT_TOKEN=xoxb-bot-canary\nSLACK_APP_TOKEN=xapp-app-canary\n')
    writeFileSync(
      join(dir, 'state/access.json'),
      JSON.stringify({ dmPolicy: 'pairing', allowFrom: [], channels: {}, pending: {} }),
      { mode: 0o600 },
    )
    writeFileSync(
      join(dir, 'socket-events.json'),
      JSON.stringify([directMessage('USTRANGER1', 'hello', '1700000000.000100')]),
    )
    writeFileSync(join(dir, 'network-drop'), '')
    let log = ''
    await runSession(dir, [target(dir)], {
      onLine: (line, session) => {
        if (line.id !== 1) return
        session.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        writeFileSync(join(dir, 'release-events'), '')
      },
      onClose: (_code, _signal, _rest, stderr) => {
        log = stderr
      },
    })
    // Both errors were printed whole, so the checks below are not vacuous.
    expect(log).toContain(
      'Error handling message: Error: A request error occurred: NETWORK_DROPPED /api/chat.postMessage',
    )
    expect(log).toContain(
      '\nError: A request error occurred: NETWORK_DROPPED /api/apps.connections.open',
    )
    expect(log.match(/code: 'slack_webapi_request_error'/g)).toHaveLength(2)
    const { pending } = JSON.parse(readFileSync(join(dir, 'state/access.json'), 'utf8'))
    const [pairingCode] = Object.keys(pending)
    expect(pairingCode).toBeTruthy()
    expect({
      botToken: log.includes('xoxb-bot-canary'),
      messageText: log.includes(pairingCode!),
      appToken: log.includes('xapp-app-canary'),
    }).toEqual({ botToken: false, messageText: false, appToken: false })
  }, 25000)

  // ccsc-wm8: the inbound gate inside the bundle, not only in source. Two DMs
  // arrive over the in-memory Socket Mode link: the first from a user the
  // allowlist does not name, the second from one it does. The allowed one
  // proves the pipeline delivers; the bundle's own journal proves the gate
  // dropped the other, so its absence is not just a lost message.
  test('the bundled gate drops an unlisted sender and delivers an allowlisted one', async () => {
    const dir = fixture('SLACK_BOT_TOKEN=xoxb-fixture\nSLACK_APP_TOKEN=xapp-fixture\n')
    writeFileSync(
      join(dir, 'state/access.json'),
      JSON.stringify({
        dmPolicy: 'allowlist',
        allowFrom: ['UALLOWED01'],
        channels: {},
        pending: {},
      }),
      { mode: 0o600 },
    )
    writeFileSync(
      join(dir, 'socket-events.json'),
      JSON.stringify([
        directMessage('USTRANGER1', 'dropped-canary', '1700000000.000100'),
        directMessage('UALLOWED01', 'delivered-canary', '1700000000.000200'),
      ]),
    )
    const notifications: Array<{ content: string; meta: Record<string, string> }> = []
    let settle: ReturnType<typeof setTimeout> | undefined
    try {
      // Unsigned journal: this test is about the gate, and the fixture has
      // no audit-signing key (signing has its own tests).
      const args = [
        target(dir),
        '--audit-log-file',
        '/fixture/state/audit.log',
        '--no-audit-signing',
      ]
      await runSession(dir, args, {
        onLine: (line, session) => {
          if (line.id === 1) {
            session.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
            writeFileSync(join(dir, 'release-events'), '')
          }
          if (line.method === 'notifications/claude/channel') {
            notifications.push(line.params)
            // Events are handled in arrival order; give the earlier drop a
            // moment to reach the journal before closing stdio.
            if (line.params.content === 'delivered-canary')
              settle = setTimeout(() => session.end(), 500)
          }
        },
        onClose: (code, signal, rest, stderr) => {
          expect(code, `${signal}: ${stderr}`).toBe(0)
          expect(rest).toBe('')
          expect(stderr).not.toContain('NETWORK_DENIED')
        },
      })
    } finally {
      clearTimeout(settle)
    }
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.content).toBe('delivered-canary')
    expect(notifications[0]!.meta.user_id).toBe('UALLOWED01')
    const journal = readFileSync(join(dir, 'state/audit.log'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    // The stranger's message was dropped by the gate, for the DM-policy
    // reason, and nobody else was.
    const drops = journal
      .filter((event) => event.kind === 'gate.inbound.drop')
      .map((event) => `${event.input?.user} ${event.input?.dropReason}`)
    expect(drops).toEqual(['USTRANGER1 dm.policy_closed'])
    // The allowlisted sender's delivery is recorded too, although a top-level
    // message has no thread_ts. Before ccsc-9vxf the journal lost this record.
    const delivers = journal
      .filter((event) => event.kind === 'gate.inbound.deliver')
      .map((event) => `${event.input?.user} ${'thread_ts' in (event.input ?? {})}`)
    expect(delivers).toEqual(['UALLOWED01 false'])
  }, 25000)

  // #356: Slack rejects a section over 3,000 characters, so a long tool
  // description used to lose the approval prompt without a log line. The
  // Details view and the multi-approver progress update had the same limit. The
  // second request has an oversized tool name, which nothing shortens, to
  // prove that a rejected post is logged.
  test('a long description still posts and updates a permission prompt, and a rejected post is logged', async () => {
    const dir = fixture('SLACK_BOT_TOKEN=xoxb-fixture\nSLACK_APP_TOKEN=xapp-fixture\n')
    writeFileSync(
      join(dir, 'state/access.json'),
      JSON.stringify({
        dmPolicy: 'allowlist',
        allowFrom: ['UALLOWED01'],
        channels: {},
        pending: {},
        policy: [
          {
            id: 'two-approvers',
            effect: 'require_approval',
            match: { tool: 'mcp__docs__execute' },
            approvers: 2,
          },
        ],
      }),
      { mode: 0o600 },
    )
    writeFileSync(
      join(dir, 'socket-events.json'),
      JSON.stringify([
        directMessage('UALLOWED01', 'run it', '1700000000.000100'),
        permissionClick('perm:more:abcde'),
        permissionClick('perm:allow:abcde'),
      ]),
    )
    let settle: ReturnType<typeof setTimeout> | undefined
    let stopWaiting = () => {}
    let log = ''
    const recorded = () =>
      existsSync(join(dir, 'posts.jsonl'))
        ? readFileSync(join(dir, 'posts.jsonl'), 'utf8').split('\n').filter(Boolean)
        : []
    try {
      await runSession(dir, [target(dir)], {
        onLine: (line, session) => {
          if (line.id === 1) {
            session.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
            writeFileSync(join(dir, 'release-events'), '')
          }
          // The prompt goes to the last active conversation, so ask only
          // after the direct message has arrived.
          if (line.method === 'notifications/claude/channel') {
            const ask = (request_id: string, tool_name: string, description: string) =>
              session.send({
                jsonrpc: '2.0',
                method: 'notifications/claude/channel/permission_request',
                params: { request_id, tool_name, description, input_preview: '{}' },
              })
            ask('abcde', 'mcp__docs__execute', 'a & b '.repeat(600))
            ask('abcdf', 'x'.repeat(3000), 'short')
            // Close stdin only after both posts and both updates, then allow a
            // moment for the rejected post to be logged.
            const wait = setInterval(() => {
              if (recorded().length < 4) return
              clearInterval(wait)
              settle = setTimeout(() => session.end(), 500)
            }, 20)
            stopWaiting = () => clearInterval(wait)
          }
        },
        onClose: (code, signal, rest, stderr) => {
          expect(code, `${signal}: ${stderr}`).toBe(0)
          expect(rest).toBe('')
          log = stderr
        },
      })
    } finally {
      stopWaiting()
      clearTimeout(settle)
    }
    const posts = recorded().map((line) => JSON.parse(line))
    const prompts = posts.filter((post) => !post.update)
    expect(prompts.map((post) => post.ok)).toEqual([true, false])
    // The text fallback keeps its reply codes.
    expect(prompts[0].text).toContain('Description shortened')
    expect(prompts[0].text).toEndWith('reply `y abcde` or `n abcde`')
    const updates = posts.filter((post) => post.update)
    expect(updates.map((post) => post.ok)).toEqual([true, true])
    expect(updates.filter((post) => post.section.includes('1/2 approvals'))).toHaveLength(1)
    for (const post of [prompts[0], ...updates])
      expect(post.section).toContain('Description shortened')
    // Only the message is logged, not the whole error object.
    expect(log).toContain(
      '[slack] permission prompt post failed: An API error occurred: invalid_blocks\n',
    )
  }, 25000)
})
