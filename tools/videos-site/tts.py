import sys, os, asyncio, certifi, json
certifi.where=lambda: os.path.expanduser('~/.ccr/ca-bundle.crt')
import edge_tts
async def go(text, voice, out, rate='+0%'):
    proxy=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
    c=edge_tts.Communicate(text, voice, rate=rate, proxy=proxy, boundary='WordBoundary')
    words=[]
    with open(out,'wb') as f:
        async for ch in c.stream():
            if ch['type']=='audio': f.write(ch['data'])
            elif ch['type']=='WordBoundary': words.append((ch['offset']/1e7,(ch['offset']+ch['duration'])/1e7,ch['text']))
    json.dump(words,open(out+'.json','w'),ensure_ascii=False)
asyncio.run(go(sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4] if len(sys.argv)>4 else '+0%'))
