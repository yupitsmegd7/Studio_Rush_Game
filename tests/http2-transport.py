"""Test-only libcurl multi transport. JSON-lines protocol uses private pipes."""
import base64
import ctypes as ct
from ctypes.util import find_library
import json
import queue
import sys
import threading
from urllib.parse import urlsplit

ORIGIN = 'studio-rush-kiit.gouravduttagd7.chatgpt.site'
LOCAL_CA = None
if len(sys.argv) == 3:
    test_target = urlsplit(sys.argv[1])
    if test_target.scheme != 'https' or test_target.hostname != '127.0.0.1' or test_target.port is None:
        raise ValueError('Fixture must be a loopback HTTPS origin')
    ORIGIN, LOCAL_CA = test_target.netloc, sys.argv[2]
curl = ct.CDLL(find_library('curl') or 'libcurl.so.4')
pointer, integer, long = ct.c_void_p, ct.c_int, ct.c_long
def api(name, output, *inputs):
    call = getattr(curl, 'curl_' + name)
    call.argtypes, call.restype = inputs, output
    return call

initialize = api('global_init', integer, long)
easy = api('easy_init', pointer)
easy_option = api('easy_setopt', integer, pointer, integer)
multi_option = api('multi_setopt', integer, pointer, integer)
info = api('easy_getinfo', integer, pointer, integer)
new_multi = api('multi_init', pointer)
add = api('multi_add_handle', integer, pointer, pointer)
remove = api('multi_remove_handle', integer, pointer, pointer)
free = api('easy_cleanup', None, pointer)
free_multi = api('multi_cleanup', integer, pointer)
perform = api('multi_perform', integer, pointer, ct.POINTER(integer))
poll = api('multi_poll', integer, pointer, pointer, integer, integer, ct.POINTER(integer))
append_header = api('slist_append', pointer, pointer, ct.c_char_p)
free_headers = api('slist_free_all', None, pointer)
error_name = api('easy_strerror', ct.c_char_p, integer)
version = api('version', ct.c_char_p)().decode()
class Message(ct.Structure):
    class Data(ct.Union):
        _fields_ = [('result',integer),('ptr',pointer)]
    _fields_ = [('kind',integer),('handle',pointer),('data',Data)]
done = api('multi_info_read', ct.POINTER(Message), pointer, ct.POINTER(integer))
write_callback = ct.CFUNCTYPE(ct.c_size_t,pointer,ct.c_size_t,ct.c_size_t,pointer)

def emit(data):
    print(json.dumps(data,separators=(',',':')),flush=True)
def check(code):
    if code: raise RuntimeError('libcurl status '+str(code))
def numeric(handle, field):
    out = long()
    check(info(handle,0x200000 + field,ct.byref(out)))
    return out.value

check(initialize(3))
pool = new_multi()
check(multi_option(pool,3,long(2)))   # CURLPIPE_MULTIPLEX
check(multi_option(pool,7,long(8)))   # MAX_HOST_CONNECTIONS
check(multi_option(pool,13,long(8)))  # MAX_TOTAL_CONNECTIONS
sessions, handles = {}, {}
def send_headers(item):
    if item['sent']: return True
    h = item['handle']
    protocol = numeric(h,46)
    if protocol != 3:  # CURL_HTTP_VERSION_2_0
        item['protocol_error']='Expected negotiated HTTP/2, libcurl reported '+str(protocol)
        return False
    item['sent']=True
    emit({'id':item['id'],'event':'headers','status':numeric(h,2),
          'headers':item['headers'],'http_version':'2','new_connections':numeric(h,26)})
    return True

@write_callback
def header(address,size,count,user):
    data=ct.string_at(address,size*count).decode('latin-1').strip()
    item=sessions[int(user)]
    if data.startswith('HTTP/'): item['headers']=[]
    elif ':' in data:
        key, value = data.split(':',1)
        item['headers'].append([key.lower(),value.strip()])
    return size*count

@write_callback
def body(address,size,count,user):
    item=sessions[int(user)]
    if not send_headers(item): return 0
    data=base64.b64encode(ct.string_at(address,size*count)).decode('ascii')
    emit({'id':item['id'],'event':'body','data':data})
    return size*count

def destroy(item):
    h=item['handle']
    remove(pool,h);free(h)
    if item['list']: free_headers(item['list'])
    handles.pop(h,None);sessions.pop(item['id'],None)

def begin(cmd):
    target=urlsplit(cmd['url'])
    if target.scheme!='https' or target.netloc!=ORIGIN or target.username or target.password:
        raise ValueError('Only the published Studio Rush HTTPS origin is supported')
    rid=cmd['id'];h=easy()
    if not h: raise RuntimeError('No libcurl easy handle')
    item={'id':rid,'handle':h,'headers':[],'sent':False,'list':None,'strings':[],'error':ct.create_string_buffer(256)}
    sessions[rid]=item;handles[h]=item
    try:
        def string(option,value):
            raw=value.encode();item['strings'].append(raw);check(easy_option(h,option,ct.c_char_p(raw)))
        def number(option,value):check(easy_option(h,option,long(value)))
        string(10002,cmd['url']) # URL
        string(10318,'https')    # PROTOCOLS_STR
        if LOCAL_CA: string(10065,LOCAL_CA) # private CA only for loopback fixture
        number(84,4)             # HTTP_VERSION_2TLS; actual selection checked per response
        number(237,1)            # PIPEWAIT
        number(265,1)            # SUPPRESS_CONNECT_HEADERS
        number(99,1)             # NOSIGNAL
        number(78,15)            # CONNECTTIMEOUT
        string(10102,'')         # ACCEPT_ENCODING, automatic decompression
        check(easy_option(h,10010,ct.cast(item['error'],pointer)))
        check(easy_option(h,20011,body));check(easy_option(h,10001,pointer(rid)))
        check(easy_option(h,20079,header));check(easy_option(h,10029,pointer(rid)))
        for key,value in cmd['headers']:
            if any(c in key+value for c in '\r\n'): raise ValueError('Invalid header')
            item['list']=append_header(item['list'],(key+': '+value).encode())
        if item['list']:check(easy_option(h,10023,pointer(item['list'])))
        if cmd.get('body') is not None:
            string(10015,cmd['body']);number(60,len(cmd['body'].encode()))
        string(10036,cmd['method'])
        check(add(pool,h))
    except Exception:
        destroy(item);raise

commands=queue.SimpleQueue()
def read():
    try:
        for line in sys.stdin:commands.put(json.loads(line))
    finally:commands.put({'op':'stop'})
threading.Thread(target=read,daemon=True).start()
emit({'event':'ready','version':version})
try:
    running=True
    while running:
        try:
            first=commands.get(timeout=0.012 if sessions else 1)
            batch=[first]
            while len(batch)<512:
                try:batch.append(commands.get_nowait())
                except queue.Empty:break
            for cmd in batch:
                if cmd['op']=='stop':
                    running=False;break
                if cmd['op']=='cancel':
                    if cmd['id'] in sessions:destroy(sessions[cmd['id']])
                elif cmd['op']=='request':
                    try:begin(cmd)
                    except Exception as exc:emit({'event':'error','id':cmd['id'],'code':'CURL_SETUP','message':str(exc)})
        except queue.Empty:pass
        if not running:break
        active=integer()
        check(perform(pool,ct.byref(active)))
        count=integer()
        while True:
            msg=done(pool,ct.byref(count))
            if not msg:break
            m=msg.contents
            if m.kind!=1:continue
            item=handles.get(m.handle)
            if not item:continue
            code=m.data.result
            if not code and send_headers(item):
                emit({'id':item['id'],'event':'end'})
            else:
                error=item.get('protocol_error') or item['error'].value.decode(errors='replace') or error_name(code).decode()
                # libcurl errors can contain a URL; projector capabilities are carried in its query.
                if 'projector=' in error:error=error.split('projector=')[0]+'projector=[redacted]'
                emit({'id':item['id'],'event':'error','code':'CURL_'+str(code),'message':error})
            destroy(item)
        if sessions:check(poll(pool,None,0,5,ct.byref(count)))
finally:
    for item in list(sessions.values()):destroy(item)
    free_multi(pool)
