#!/usr/bin/env python3
"""Per-thread CPU and wakeups of idle daemons with one app each, side by side. Usage: idle.py [seconds]"""
import os, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CACHE = os.path.expanduser('~/.cache')
BUILD = f'{CACHE}/ab-spike-build/probe'
SECONDS = int(sys.argv[1]) if len(sys.argv) > 1 else 60

subprocess.run(['bun', 'build', f'{HERE}/idle-probe.ts', '--target=bun', '--external=ws', '--splitting', f'--outdir={BUILD}'],
               cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
subprocess.run(['bun', 'build', f'{HERE}/idle-probe.ts', '--target=node', '--external=ws', '--outfile', f'{ROOT}/dist/spike-probe.mjs'],
               cwd=ROOT, check=True, stdout=subprocess.DEVNULL)

NEVER = '2000000000'
OFF = {'BUN_GC_TIMER_DISABLE': '1'}
bun = ['bun', '--smol', f'{BUILD}/idle-probe.js']
node = ['node', '--max-semi-space-size=1', f'{ROOT}/dist/spike-probe.mjs']
CASES = []
for impl, base in (('server', bun), ('bun-server', bun)):
    CASES += [(f'bun {impl}', base, {'IMPL': impl}),
              (f'bun {impl}, no heartbeat', base, {'IMPL': impl, 'HEARTBEAT_MS': NEVER}),
              (f'bun {impl}, no GC timer', base, {'IMPL': impl, **OFF}),
              (f'bun {impl}, neither', base, {'IMPL': impl, 'HEARTBEAT_MS': NEVER, **OFF})]
for knob in ('BUN_JSC_numberOfGCMarkers=1', 'MIMALLOC_PURGE_DELAY=-1', 'BUN_GC_TIMER_INTERVAL=60000'):
    CASES += [(knob, bun, {'IMPL': 'bun-server', **dict([knob.split('=')])})]
CASES += [('node server', node, {'IMPL': 'server'}),
          ('bun empty, one 2e9 ms timer', ['bun', '--smol', '-e', 'setInterval(()=>{},2e9)'], None)]

def threads(pid):
    out = {}
    for t in os.listdir(f'/proc/{pid}/task'):
        d = f'/proc/{pid}/task/{t}'
        status = dict(l.split(':', 1) for l in open(f'{d}/status'))
        out[t] = (open(f'{d}/comm').read().strip(), int(open(f'{d}/schedstat').read().split()[0]) / 1e6,
                  int(status['voluntary_ctxt_switches']))
    return out

procs, running = [], []
try:
    for name, cmd, extra in CASES:
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            port = s.getsockname()[1]
        env = {**os.environ, 'AGENT_BRIDGE_STATE_DIR': tempfile.mkdtemp(prefix='ab-idle.', dir=CACHE), 'PORT': str(port), **(extra or {})}
        d = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL)
        procs.append(d)
        if extra is not None:
            time.sleep(0.5)
            procs.append(subprocess.Popen(['node', f'{HERE}/fake-app.mjs'], env={**env, 'NAME': 'Target'}))
        running.append((name, d, env['AGENT_BRIDGE_STATE_DIR']))
    time.sleep(40)
    start = {name: threads(d.pid) for name, d, _ in running}
    time.sleep(SECONDS)
    for name, d, _ in running:
        end = threads(d.pid)
        rows = {}
        for t, (comm, cpu, wakes) in end.items():
            _, cpu0, wakes0 = start[name].get(t, (comm, 0, 0))
            r = rows.setdefault(comm, [0, 0])
            r[0] += cpu - cpu0
            r[1] += wakes - wakes0
        total = sum(r[0] for r in rows.values()) * 30 / SECONDS
        detail = ', '.join(f'{k} {v[0] * 30 / SECONDS:.2f}ms/{v[1] * 30 // SECONDS}w' for k, v in sorted(rows.items(), key=lambda x: -x[1][0]) if v[1] or v[0])
        rss = next(int(l.split()[1]) / 1024 for l in open(f'/proc/{d.pid}/status') if l.startswith('VmRSS'))
        print(f'{rss:5.1f} MB {name:34} {total:7.2f} ms per 30 s | {detail}')
finally:
    for p in reversed(procs):
        p.terminate()
    for p in procs:
        p.wait(timeout=10)
    for *_, state in running:
        subprocess.run(['rm', '-rf', state])
    os.path.exists(f'{ROOT}/dist/spike-probe.mjs') and os.remove(f'{ROOT}/dist/spike-probe.mjs')
