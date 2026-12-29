import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import threading

path = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'ainestra-checkin.sgmodule'
cli = os.environ.get('SURGE_CLI') or shutil.which('surge-cli') or '/Applications/Surge.app/Contents/Applications/surge-cli'
if not Path(cli).is_file():
    raise SystemExit('Module validation requires Surge Mac. Set SURGE_CLI to its surge-cli executable.')
proc = subprocess.Popen([cli, 'lsp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
messages = queue.Queue()

def reader():
    while True:
        headers = {}
        while True:
            line = proc.stdout.readline()
            if not line:
                return
            if line in (b'\r\n', b'\n'):
                break
            key, value = line.decode().split(':', 1)
            headers[key.lower()] = value.strip()
        messages.put(json.loads(proc.stdout.read(int(headers['content-length']))))

def send(obj):
    data = json.dumps(obj).encode()
    proc.stdin.write(('Content-Length: %d\r\n\r\n' % len(data)).encode() + data)
    proc.stdin.flush()

threading.Thread(target=reader, daemon=True).start()
try:
    send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'processId': None, 'rootUri': path.parent.as_uri(), 'capabilities': {}}})
    while True:
        item = messages.get(timeout=15)
        if item.get('id') == 1:
            assert 'result' in item, item
            break
    send({'jsonrpc': '2.0', 'method': 'initialized', 'params': {}})
    send({'jsonrpc': '2.0', 'method': 'textDocument/didOpen', 'params': {'textDocument': {'uri': path.as_uri(), 'languageId': 'surge-module', 'version': 1, 'text': path.read_text()}}})
    while True:
        item = messages.get(timeout=15)
        if item.get('method') == 'textDocument/publishDiagnostics':
            diagnostics = item['params']['diagnostics']
            print(json.dumps({'module': path.name, 'diagnostics': diagnostics}, ensure_ascii=False))
            assert not diagnostics, 'Module has diagnostics'
            break
    send({'jsonrpc': '2.0', 'id': 2, 'method': 'shutdown', 'params': None})
    while messages.get(timeout=5).get('id') != 2:
        pass
    send({'jsonrpc': '2.0', 'method': 'exit', 'params': None})
finally:
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.terminate()
        proc.wait(timeout=5)
