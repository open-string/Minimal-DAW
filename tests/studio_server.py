"""Connect UI tests only to the process they just started."""
import json
from pathlib import Path
import time


def server_url(server, home):
    state = Path(home) / 'web.json'
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if server.poll() is not None:
            raise RuntimeError(f'Test server exited with status {server.returncode}')
        if state.exists():
            info = json.loads(state.read_text())
            if info['pid'] != server.pid or info['host'] != '127.0.0.1':
                raise RuntimeError('Refusing to use a different studio session')
            return info['url']
        time.sleep(.05)
    raise TimeoutError('Timed out waiting for the private test server')
