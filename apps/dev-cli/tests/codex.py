import os, json,subprocess,threading
from pathlib import Path
assert Path(os.environ['CODEX_HOME']).resolve()==Path.cwd()/'codex-home'
p=subprocess.Popen(['codex','app-server'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=open('test.log','w'),text=True)
watch=threading.Timer(24,p.kill);watch.start()
def request(method,params,i=None):
 msg=dict(jsonrpc='2.0',method=method,params=params)
 if i is not None:msg['id']=i
 print(json.dumps(msg),file=p.stdin,flush=True)
 if i is None:return
 for line in p.stdout:
  r=json.loads(line)
  if r.get("id")==i and "method" not in r:
   if "error" in r: raise RuntimeError(r["error"])
   return r["result"]
 raise RuntimeError("No response")
try:
 request('initialize',dict(clientInfo=dict(name='probe',version='1'),capabilities=dict(experimentalApi=True)),1)
 request('initialized',{})
 r=request('thread/start',dict(cwd=os.getcwd(),ephemeral=True,approvalPolicy='never',sandbox='read-only'),2)
 tid=r['thread']['id']
 tools=request('mcpServerStatus/list',dict(threadId=tid,serverName="flatline"),3)
 print(str(tools)[:690],flush=True)
 assert tools['data'][0]['runtimeStatus']=='connected' and 'get_pattern' in tools['data'][0]['tools']
 for i,key in enumerate(['resilience.backoff','unknown'],4):
  call=request('mcpServer/tool/call',dict(server='flatline',tool='get_pattern',threadId=tid,arguments={'id':key}),i)
  print(str(call)[:640])
  if i==4: assert call['structuredContent']['id']=='resilience.backoff'
  else: assert call['isError'] and 'invalid_query_or_unknown_record' in str(call)
finally:
 watch.cancel();p.terminate();p.wait(timeout=6)
