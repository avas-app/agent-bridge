#!/usr/bin/env python3
"""Idle and 20k-call RSS/CPU of daemon variants. Usage: bench.py <out.jsonl> [reps]"""
import json, os, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CACHE = os.path.expanduser('~/.cache')
BUILD = f'{CACHE}/ab-spike-build'
LOAD = os.path.expanduser('~/dev/scratch/agent-bridge/mem-bench/mcp-load.mjs')
CALLS = 20000

for src, name in [('spike/bun-daemon/baseline-cli.ts', 'baseline'), ('src/daemon/bun-cli.ts', 'native'),
                  ('spike/bun-daemon/floor.ts', 'floor')]:
    subprocess.run(['bun', 'build', src, '--target=bun', '--external=ws', f'--outfile={BUILD}/{name}.js'],
                   cwd=ROOT, check=True, stdout=subprocess.DEVNULL)

VARIANTS = {
    'current --smol': ['bun', '--smol', f'{BUILD}/baseline.js'],
    'native --smol': ['bun', '--smol', f'{BUILD}/native.js'],
    'native': ['bun', f'{BUILD}/native.js'],
    'floor --smol': ['bun', '--smol', f'{BUILD}/floor.js'],
}
VARIANTS = {k: v for k, v in VARIANTS.items() if k in os.environ.get('ONLY', ','.join(VARIANTS)).split(',')}

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def cpu_ms(pid):
    # The process CPU clock: every thread, nanosecond resolution.
    return time.clock_gettime(((~pid) << 3) | 2) * 1000

def rss(pid, key):
    for line in open(f'/proc/{pid}/status'):
        if line.startswith(key + ':'):
            return round(int(line.split()[1]) / 1024, 1)

def run(name, cmd, napps):
    state = tempfile.mkdtemp(prefix='ab-bench.', dir=CACHE)
    env = {**os.environ, 'AGENT_BRIDGE_STATE_DIR': state}
    port = free_port()
    procs = []
    try:
        d = subprocess.Popen([*cmd, '--port', str(port)], env=env, stdout=subprocess.DEVNULL)
        procs.append(d)
        time.sleep(0.5)
        for i in range(napps):
            procs.append(subprocess.Popen(['node', f'{HERE}/fake-app.mjs'],
                                          env={**env, 'PORT': str(port), 'NAME': f'Other{i}' if i else 'Target'}))
        time.sleep(5)
        before = cpu_ms(d.pid)
        time.sleep(30)
        r = {'variant': name, 'apps': napps, 'idle_rss': rss(d.pid, 'VmRSS'), 'idle_cpu': round(cpu_ms(d.pid) - before, 2)}
        if not name.startswith('floor'):
            before = cpu_ms(d.pid)
            pick = ['--device', 'Target'] if napps > 1 else []
            out = subprocess.run(['node', LOAD, 'node', f'{ROOT}/dist/cli.js', 'mcp', '--transport', 'daemon', '--no-session', *pick],
                                 env={**env, 'N': str(CALLS)}, capture_output=True, text=True, check=True, timeout=600).stdout
            line = next(l for l in out.splitlines() if l.startswith('calls '))
            assert f'calls {CALLS} errors 0 ' in line, out
            used = cpu_ms(d.pid) - before
            r.update(peak_rss=rss(d.pid, 'VmHWM'), after_rss=rss(d.pid, 'VmRSS'), load_cpu=round(used),
                     us_per_call=round(used * 1000 / CALLS, 1), ms_wall=float(line.split()[-2]))
        assert d.poll() is None
        return r
    finally:
        for p in reversed(procs):
            p.terminate()
        for p in procs:
            p.wait(timeout=10)
        subprocess.run(['rm', '-rf', state])

out, reps = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 3
for rep in range(reps):
    for napps in (1, 10):
        for name, cmd in VARIANTS.items():
            r = {**run(name, cmd, napps), 'rep': rep, 'load1': round(os.getloadavg()[0], 1)}
            print(json.dumps(r), flush=True)
            open(out, 'a').write(json.dumps(r) + '\n')
