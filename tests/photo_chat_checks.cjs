// Offline checks: built UI, simulated API/socket, and fake camera/microphone only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = 'http://127.0.0.1:4175';
(async () => {
  const { photoFrames, MAX_PHOTO_BYTES, stripJpegMetadata } = await import(pathToFileURL(path.resolve(__dirname, '../dashboard/src/features/voice/photoUtils.js')));
  const { tFor } = await import(pathToFileURL(path.resolve(__dirname, '../dashboard/src/i18n/translations.js')));
  const large = Buffer.alloc(MAX_PHOTO_BYTES, 7);
  const frames = [...photoFrames(large.buffer.slice(large.byteOffset, large.byteOffset + large.length))];
  assert(frames.every((frame) => frame[0] === 2 && frame.length <= 24577));
  assert(Buffer.concat(frames.map((frame) => Buffer.from(frame.subarray(1)))).equals(large));
  assert.equal(frames.length, 86, 'Fewer messages than the previous base64 transport');
  const jpeg = Uint8Array.from([255,216,255,225,0,8,69,120,105,102,0,0,255,218,0,2,4,5,255,217]);
  const stripped = stripJpegMetadata(jpeg);
  assert(stripped.hadExif);
  assert.deepEqual([...new Uint8Array(await stripped.blob.arrayBuffer())], [255,216,255,218,0,2,4,5,255,217]);
  assert.throws(() => stripJpegMetadata(Uint8Array.from([255,216,255,225,255,255])));
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    for (const [width, language] of [[320,'en'],[390,'te'],[768,'hi'],[1024,'en'],[1440,'en']]) {
      const t = tFor(language);
      const context = await browser.newContext({ viewport: { width, height: 900 }, permissions: ['camera','microphone'], reducedMotion:'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [], messages = [], starts = [], completed = [];
      let connections = 0, rejectPhoto = true, active, agent;
      const reply = {en:'First streamed reply',te:'మొదటి జవాబు',hi:'पहला जवाब'}[language];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', (route) => {
        const target = new URL(route.request().url());
        if (target.origin !== origin) return route.abort();
        if (!target.pathname.startsWith('/api/')) {
          const relative = target.pathname.startsWith('/dashboard/assets/') ? target.pathname.slice('/dashboard/'.length) : 'index.html';
          return route.fulfill({contentType: relative.endsWith('.js')?'application/javascript':relative.endsWith('.css')?'text/css':'text/html',
            body:fs.readFileSync(path.resolve(__dirname,'../dashboard/dist',relative))});
        }
        assert.equal(route.request().method(),'GET','No financial/extraction writes');
        return route.fulfill({json: target.pathname.endsWith('/auth/session') ? {
          merchant_id:'00000000-0000-0000-0000-000000000001',csrf_token:'fixture',auth_provider:'google',needs_onboarding:false,
          preferred_language:language,business_name:'Photo Test Shop'} : target.pathname.endsWith('/auth/config')?{}
          :target.pathname.endsWith('/recovery')?{candidates:[],transactions:[]}:target.pathname.endsWith('/summary')?{}:[]});
      });
      await page.routeWebSocket('**/api/v1/voice/live?protocol=2',(ws)=>{
        agent=ws;connections++;
        ws.send(JSON.stringify({type:'session.ready',conversation_id:'same-agent',binary_protocol:2,input_audio:'audio/pcm;rate=16000',output_audio:'audio/pcm;rate=24000'}));
        ws.onMessage((raw)=>{
          if(typeof raw!=='string') {
            const frame=Buffer.from(raw);
            assert(frame.length<=32768);
            if(frame[0]===1){messages.push({type:'audio'});return;}
            assert.equal(frame[0],2);
            assert(active,'Photo has a start record');
            active.parts.push(frame.subarray(1));active.received+=frame.length-1;
            ws.send(JSON.stringify({type:'photo.progress',request_id:active.request_id,received_bytes:active.received,total_bytes:active.byte_count}));
            return;
          }
          const command=JSON.parse(raw);messages.push(command);
          if(command.type==='photo.start'){active={...command,parts:[],received:0};starts.push(command);}
          if(command.type==='photo.end'){
            const upload=active;completed.push(Buffer.concat(upload.parts));
            assert.equal(upload.received,upload.byte_count);
            setTimeout(()=>ws.send(JSON.stringify(rejectPhoto?{type:'error',code:'PHOTO_INVALID',request_id:command.request_id}
              :{type:'photo.received',request_id:command.request_id,byte_count:upload.received,validation_ms:1.25,server_upload_ms:25})),300);
            // Keep the first rejected attempt deterministic even when the UI retries.
            if(rejectPhoto)setTimeout(()=>{rejectPhoto=false;},310);
          }
          if(command.type==='text'){
            ws.send(JSON.stringify({type:'photo.interrupted',request_id:starts.at(-1)?.request_id}));
            ws.send(JSON.stringify({type:'transcript',role:'agent',text:reply,finished:true}));
            ws.send(JSON.stringify({type:'turn.complete'}));
          }
        });
      });
      await page.goto(origin+'/dashboard/');
      const composer=page.locator('form[aria-label="'+t.voice.messageComposer+'"]:visible');
      await composer.waitFor();
      assert.equal(await page.getByRole('button',{name:'Extract',exact:true}).count(),0);
      await page.getByRole('button',{name:t.voice.startMic,exact:true}).filter({visible:true}).click();
      await page.getByRole('button',{name:t.voice.stopMic,exact:true}).filter({visible:true}).waitFor();
      const bill=Buffer.from(await page.evaluate(()=>{
        const canvas=document.createElement('canvas');canvas.width=1800;canvas.height=2400;
        const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1800,2400);ctx.fillStyle='black';ctx.font='16px sans-serif';
        for(let i=0;i<90;i++)ctx.fillText('Bill line '+i+' | Rice 0.333 kg | Unit 49.99 | Amount 16.65',60,80+i*24);
        return canvas.toDataURL('image/jpeg',0.9).split(',')[1];
      }),'base64');
      let fileChoosers=0;
      page.on('filechooser',()=>fileChoosers++);
      await composer.getByRole('button',{name:t.voice.addPhoto,exact:true}).click();
      const chooserPromise=page.waitForEvent('filechooser');
      await composer.getByRole('button',{name:t.voice.uploadPhoto,exact:true}).click();
      await (await chooserPromise).setFiles({name:'fine-print.jpg',mimeType:'image/jpeg',buffer:bill});
      await composer.getByRole('img',{name:t.voice.photoPreview}).waitFor();
      assert.equal(starts.length,0,'Selecting does not send');
      await composer.getByRole('textbox').fill('Read this bill');
      await composer.getByRole('button',{name:t.voice.sendText,exact:true}).click();
      await page.getByRole('progressbar',{name:t.voice.photoStages.uploading}).waitFor();
      assert.equal(await page.locator('img[alt="'+t.voice.photoPreview+'"]:visible').count(),1,'Photo appears immediately in chat');
      await composer.getByRole('alert').waitFor();
      await composer.getByRole('img',{name:t.voice.photoPreview}).waitFor();
      await page.waitForTimeout(30);
      await composer.getByRole('button',{name:t.voice.sendText,exact:true}).click();
      await composer.getByRole('img',{name:t.voice.photoPreview}).waitFor({state:'detached'});
      await page.getByRole('status').filter({hasText:t.voice.photoStages.reading}).waitFor();
      assert(completed.every((bytes)=>bytes.equals(bill)),'Compact bill JPEG data preserved exactly');
      assert.equal(starts.length,2);assert.equal(starts[0].request_id,starts[1].request_id);
      if(width===320)await page.getByText(t.voice.photoLongWait,{exact:true}).filter({visible:true}).waitFor();
      if(process.env.PHOTO_SCREENSHOTS){fs.mkdirSync(process.env.PHOTO_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.PHOTO_SCREENSHOTS,`photo-wait-${width}-${language}.png`),fullPage:true});}
      const id=starts.at(-1).request_id;
      agent.send(JSON.stringify({type:'photo.processing',request_id:id,phase:'checking'}));
      await page.getByRole('status').filter({hasText:t.voice.photoStages.checking}).waitFor();
      agent.send(JSON.stringify({type:'photo.processing',request_id:id,phase:'preparing'}));
      await page.getByRole('status').filter({hasText:t.voice.photoStages.preparing}).waitFor();
      agent.send(JSON.stringify({type:'transcript',photo_request_id:id,role:'agent',text:reply,finished:false}));
      await page.getByText(reply,{exact:true}).filter({visible:true}).waitFor();
      await page.getByRole('status').filter({hasText:t.voice.photoStages.responding}).waitFor();
      // No audio or turn completion has been sent: partial text must already be visible.
      agent.send(JSON.stringify({type:'transcript',photo_request_id:id,role:'agent',text:reply+' 123',finished:true}));
      agent.send(JSON.stringify({type:'turn.complete',photo_request_id:id}));
      await page.getByText(reply+' 123',{exact:true}).filter({visible:true}).waitFor();
      await page.getByRole('status').filter({hasText:t.voice.photoStages.done}).waitFor();
      assert(messages.some((message)=>message.type==='audio'),'Microphone still streams');
      assert.equal(connections,1,'All input shares one live agent');
      if(width>=1024){
        await page.getByRole('button',{name:t.nav.telemetry,exact:true}).click();
        const timings=page.getByRole('region',{name:t.voice.photoTimings});await timings.waitFor();
        assert((await timings.innerText()).includes(t.voice.photoTimingLabels.responseMs));
        assert.equal(await timings.locator('div').filter({has:page.locator('dt',{hasText:t.voice.photoTimingLabels.firstAudioMs})}).locator('dd').innerText(),'—');
        await page.getByRole('button',{name:t.nav.voice,exact:true}).click();
      }
      await composer.getByRole('button',{name:t.voice.addPhoto,exact:true}).click();
      await composer.getByRole('button',{name:t.voice.takePhoto,exact:true}).click();
      const camera=page.getByRole('dialog',{name:t.voice.takePhoto});await camera.waitFor();
      await page.waitForFunction(()=>document.querySelector('dialog video')?.videoWidth>0);
      await page.evaluate(()=>{window.cameraTracks=document.querySelector('dialog video').srcObject.getTracks();});
      await camera.getByRole('button',{name:t.voice.takePhoto,exact:true}).click();
      await camera.waitFor({state:'detached'});await composer.getByRole('img',{name:t.voice.photoPreview}).waitFor();
      assert.equal(fileChoosers,1,'Take photo opens the camera; only Upload photo opens a file picker');
      assert(await page.evaluate(()=>window.cameraTracks.every(track=>track.kind==='video'&&track.readyState==='ended')),'Capture releases the video-only camera stream');
      await composer.getByRole('button',{name:t.voice.removePhoto}).click();
      if(width===390){
        await page.evaluate(()=>{
          const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia=(constraints)=>{
            navigator.mediaDevices.getUserMedia=original;
            return Promise.reject(new DOMException('Camera denied','NotAllowedError'));
          };
        });
        await composer.getByRole('button',{name:t.voice.addPhoto,exact:true}).click();
        await composer.getByRole('button',{name:t.voice.takePhoto,exact:true}).click();
        await composer.getByRole('alert').filter({hasText:t.voice.cameraUnavailable}).waitFor();
        assert.equal(fileChoosers,1,'Denied camera permission does not silently open a file picker');
      }
      if(width===1440){
        await composer.getByLabel(t.voice.uploadPhoto,{exact:true}).setInputFiles({name:'second-bill.jpg',mimeType:'image/jpeg',buffer:bill});
        await composer.getByRole('img',{name:t.voice.photoPreview}).waitFor();
        await composer.getByRole('button',{name:t.voice.sendText,exact:true}).click();
        await page.getByRole('status').filter({hasText:t.voice.photoStages.reading}).waitFor();
        await page.getByRole('button',{name:t.voice.stopPhotoResponse,exact:true}).filter({visible:true}).click();
        await page.getByRole('status').filter({hasText:t.voice.photoStages.stopped}).waitFor();
        await page.getByRole('button',{name:t.voice.startMic,exact:true}).filter({visible:true}).waitFor();
      }
      await composer.getByLabel(t.voice.uploadPhoto,{exact:true}).setInputFiles({name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('invalid')});
      await composer.getByRole('alert').waitFor();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'No horizontal overflow');
      assert.deepEqual(errors,[]);
      console.log(`PASS ${width}px ${language}: camera capture, distinct file picker, binary upload, preserved bill, progress, retry, localized waits, streamed text, shared mic${width>=1024?', separate timings':''}`);
      await context.close();
    }
  } finally {await browser.close();}
})().catch((error)=>{console.error(error);process.exitCode=1;});
