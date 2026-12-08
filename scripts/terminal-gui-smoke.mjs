import { _electron as electron,expect } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { root,localPath,runtimeEnvironment,closeTestApplication } from './environment.mjs';
import { startSSHFixture } from './fixtures/ssh-server.mjs';
const base=localPath(`fixtures/pty-gui-${randomUUID()}`),env=runtimeEnvironment(`pty-gui-${randomUUID()}`);Object.assign(process.env,env);const {default:executablePath}=await import('electron');let application,fixture;const sessions=[];

async function verifyBottomRow(page, pane, columnsAndRows, stream, prompt) {
  const rows = pane.locator('.xterm-rows > div');
  await expect.poll(async () => {
    const remote = columnsAndRows();
    return Boolean(remote && remote.rows === await rows.count());
  }).toBe(true);
  const { rows: remoteRows } = columnsAndRows();
  stream.write(`\x1b[${remoteRows};1H\x1b[2K${prompt}`);
  const bottomRow = rows.last();
  await expect(bottomRow).toContainText(prompt);
  const bounds = await bottomRow.evaluate(row => {
    const host = row.closest('.terminal-host');
    const terminal = host.getBoundingClientRect();
    const line = row.getBoundingClientRect();
    const style = getComputedStyle(host);
    const padding = Number.parseFloat(style.paddingBottom);
    const viewportColor = getComputedStyle(host.querySelector('.xterm-viewport')).backgroundColor;
    return {
      bottom: line.bottom,
      height: line.height,
      space: terminal.bottom - padding - line.bottom,
      themedRemainder: viewportColor === style.backgroundColor,
    };
  });
  const shelf = await page.getByRole('complementary', { name: 'Transfer status' }).boundingBox();
  assert.ok(shelf);
  assert.ok(bounds.themedRemainder);
  assert.ok(bounds.height > 0);
  assert.ok(bounds.space >= -0.5 && bounds.space < bounds.height + 1, JSON.stringify(bounds));
  assert.ok(bounds.bottom <= shelf.y + 0.5, JSON.stringify({ bounds, shelf }));
  return { remoteRows, rowHeight: bounds.height, rowBottom: bounds.bottom, contentGap: bounds.space, shelfTop: shelf.y };
}

try{
 await fs.mkdir(join(base,'etc'),{recursive:true});await fs.mkdir(join(base,'home/fixture'),{recursive:true});await fs.writeFile(join(base,'etc/os-release'),'ID=ubuntu\nVERSION_ID=24.04\n');
 fixture=await startSSHFixture(base,{shell:({accept,session})=>{const stream=accept(),state={stream,raw:[],attributes:[],commands:[],signals:[],line:''};sessions.push(state);session.on('signal',(acceptSignal,_reject,info)=>{state.signals.push(info.name);acceptSignal?.();});stream.on('data',bytes=>{state.raw.push(Buffer.from(bytes));let text=bytes.toString('utf8').replace(/\x1b\[\?[0-9;]*c/gu,value=>{state.attributes.push(value);return '';});if(!text)return;if(text.includes('\x03')){state.line='';stream.write('^C\r\nfixture$ ');return;}stream.write(text.replace(/\r/gu,'\r\n').replace(/(?<!\r)\n/gu,'\r\n'));text=text.replace(/\x1b\[(200|201)~/gu,'');for(const character of text){if(character==='\r'){state.commands.push(state.line);stream.write(`\r\ncommand ${state.line}\r\nfixture$ `);state.line='';}else state.line+=character;}});stream.write('\x1b[?2004hfixture$ \x1b[c\x1b]0;forged-title\x07\x1b]8;;https://example.invalid\x07link\x1b]8;;\x07\x1b]52;c;c2VjcmV0\x07');}});
 application=await electron.launch({executablePath,args:[`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`,root],cwd:root,env,timeout:15000});const page=await application.firstWindow();page.setDefaultTimeout(20000);await page.getByTestId('engine-state').filter({hasText:'Connection engine ready'}).waitFor();const originalTitle=await page.title();
 await application.evaluate(({app,clipboard,BrowserWindow})=>{app.focus({steal:true});const main=BrowserWindow.getAllWindows()[0];main.focus();main.webContents.focus();app.__ptyInput=[];const wc=main.webContents;app.__ptyNativeFocus=wc.isFocused();wc.isFocused=()=>true;wc.on('before-mouse-event',(_event,input)=>app.__ptyInput.push({type:input.type,button:input.button,focus:wc.isFocused()}));app.__ptyClipboard={reads:0,writes:0,text:'line-one\nline-two',deferred:false,resolve:null};clipboard.readText=async()=>{const value=app.__ptyClipboard;value.reads++;if(value.deferred)return new Promise(done=>{value.resolve=done;});return value.text;};clipboard.writeText=()=>{app.__ptyClipboard.writes++;};});
 const profileId=await page.evaluate(async port=>{const profile=await window.sshOS.profile.create({name:'PTY GUI 검사',host:'127.0.0.1',port,username:'fixture',authentication:'password'});await window.sshOS.session.connect(profile.id,{password:'test-only',saveSecret:false});return profile.id;},fixture.port);await page.getByRole('button',{name:'Confirm fingerprint and connect'}).click();await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions.some(row=>row.sessionToken!==null && row.os==='supported'))).toBe(true);
 const launcher=page.getByRole('button',{name:'Console',exact:true});await launcher.click();const first=page.getByRole('region',{name:'Terminal 1 · PTY GUI 검사',exact:true});await first.getByText('Input enabled',{exact:true}).waitFor();await expect.poll(()=>sessions[0]?.attributes.length).toBe(1);await expect.poll(()=>first.locator('.xterm-rows').textContent()).toContain('fixture$');assert.equal(await page.title(),originalTitle);assert.equal(await first.locator('.xterm a').count(),0);assert.equal((await application.evaluate(({app})=>app.__ptyClipboard)).reads,0);assert.equal((await application.evaluate(({app})=>app.__ptyClipboard)).writes,0);
 const originalSize = await application.evaluate(({BrowserWindow}) => {
   const window = BrowserWindow.getAllWindows()[0];
   const size = window.getSize();
   window.setSize(...window.getMinimumSize());
   return size;
 });
 const remoteSize = () => fixture.metrics.windowChanges.at(-1);
 const minimum = await verifyBottomRow(page, first, remoteSize, sessions[0].stream, 'fixture@demo:~$');
 await application.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
 await expect.poll(() => remoteSize()?.rows).toBeLessThan(minimum.remoteRows);
 const zoomed = await verifyBottomRow(page, first, remoteSize, sessions[0].stream, 'fixture@demo:~/work$');
 await page.getByRole('button',{name:'Desktop',exact:true}).click();
 await application.evaluate(({BrowserWindow}, size) => {
   const window = BrowserWindow.getAllWindows()[0];
   window.webContents.setZoomFactor(1);
   window.setSize(...size);
 }, originalSize);
 await launcher.click();
 await expect.poll(() => remoteSize()?.rows).toBeGreaterThanOrEqual(minimum.remoteRows);
 const restored = await verifyBottomRow(page, first, remoteSize, sessions[0].stream, 'fixture@demo:~/releases$ # 마지막 줄 gypqj');
 const evidence = localPath('evidence/2026-12-desktop-polish');
 await fs.writeFile(join(evidence, 'console-geometry.json'), JSON.stringify({ minimum, zoomed, restored }, null, 2) + '\n');
 await page.screenshot({ path: join(evidence, 'console.png') });
 const firstWindow=await page.evaluate(async()=>(await window.sshOS.desktop.getWindowSnapshot()).find(row=>row.kind==='terminal'));let descriptor=await page.evaluate(id=>window.sshOS.terminal.get(id),firstWindow.windowId);await page.waitForTimeout(1100);assert.equal(await page.evaluate(async token=>{try{await window.sshOS.terminal.requestPaste(token);return false;}catch(error){return error.message.includes('INPUT_INVALID');}},descriptor.terminalToken),true);
 const boundary=await page.evaluate(async token=>{const result=[];for(const text of ['a'.repeat(65536),'\n'.repeat(65536),'가'.repeat(21845)+'a']){const preview=await window.sshOS.terminal.previewPaste(token,text);result.push({length:preview.byteLength,confirmation:preview.requiresConfirmation,exact:preview.text===text});await window.sshOS.terminal.releasePaste(preview.confirmationToken);}for(const text of ['a'.repeat(65537),'가'.repeat(21846)]){try{await window.sshOS.terminal.previewPaste(token,text);result.push('unexpected acceptance');}catch(error){result.push(error.message.includes('INPUT_INVALID'));}}return result;},descriptor.terminalToken);assert.deepEqual(boundary,[{length:65536,confirmation:true,exact:true},{length:65536,confirmation:true,exact:true},{length:65536,confirmation:true,exact:true},true,true]);assert.equal(Buffer.concat(sessions[0].raw).toString().includes('aaaa'),false);
 const input=first.getByLabel('Remote terminal input');await input.click();await input.pressSequentially('echo fixture',{delay:20});await input.press('Enter');await expect.poll(()=>sessions[0].commands).toEqual(['echo fixture']);await input.press('Control+C');await expect.poll(()=>Buffer.concat(sessions[0].raw).includes(3)).toBe(true);assert.deepEqual(sessions[0].signals,[]);
 // Deliver adjacent text events before the first packet is acknowledged.
 const queueStart = Buffer.concat(sessions[0].raw).length;
 const insertBurst = texts => input.evaluate((element, values) => {
   for (const data of values) element.dispatchEvent(new InputEvent('input', {data, inputType:'insertText', bubbles:true}));
 }, texts);
 await insertBurst(['accepted', 'x'.repeat(65537)]);
 await expect(first.getByText(/Input queue full/)).toBeVisible();
 await expect.poll(() => Buffer.concat(sessions[0].raw).subarray(queueStart).toString()).toBe('accepted');
 await expect(input).toBeEnabled();
 await insertBurst(['x'.repeat(65537), 'ready']);
 await expect.poll(() => Buffer.concat(sessions[0].raw).subarray(queueStart).toString()).toBe('acceptedready');
 await expect(first.getByText('Input enabled', {exact:true})).toBeVisible();
 // Use the real renderer file-picker route with a local, owned fixture. OS Finder/Explorer drops remain a native acceptance test.
 const filePath=join(base,'terminal-file.txt');
 await fs.writeFile(filePath,'\uFEFFfirst\tline\r\n');
 const pickFile=async()=>{
   const chooser=page.waitForEvent('filechooser');
   await first.getByRole('button',{name:'Insert text file…'}).click();
   await (await chooser).setFiles(filePath);
 };
 const rawSize=()=>Buffer.concat(sessions[0].raw).length;
 const beforeFile=rawSize();
 const excludedDrops=await input.evaluate(element=>
   ["text/plain","text/uri-list","mixed"].map(kind=>{
     const transfer=new DataTransfer();
     transfer.setData(kind==="mixed"?"text/plain":kind,"irrelevant");
     if(kind==="mixed")transfer.items.add(new File(["fixture"],"fixture.txt"));
     const event=new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:transfer});
     element.dispatchEvent(event);
     return event.defaultPrevented;
   })
 );
 assert.deepEqual(excludedDrops,[true,true,true]);
 assert.equal(rawSize(),beforeFile);
 await pickFile();
 const filePreview=page.getByRole('dialog',{name:'Confirm terminal paste'});
 await expect(filePreview.getByRole('button',{name:'Cancel'})).toBeFocused();
 await expect(filePreview.getByText(/Final newline Present/)).toBeVisible();
 assert.equal(rawSize(),beforeFile);
 await filePreview.getByRole('button',{name:'Cancel'}).click();
 await expect(filePreview).toHaveCount(0);
 assert.equal(rawSize(),beforeFile);
 // Leave the active Console and return while Chromium is still reading the chosen file.
 await page.evaluate(()=>{
   const original=Blob.prototype.arrayBuffer;
   Blob.prototype.arrayBuffer=async function(){
     Blob.prototype.arrayBuffer=original;
     await new Promise(resolve=>{window.__finishTerminalFileRead=resolve;});
     return original.call(this);
   };
 });
 await pickFile();
 await page.waitForFunction(()=>typeof window.__finishTerminalFileRead==='function');
 await page.getByRole('button',{name:'Desktop',exact:true}).click();
 await launcher.click();
 await page.evaluate(()=>{window.__finishTerminalFileRead();delete window.__finishTerminalFileRead;});
 await first.getByText('Input enabled',{exact:true}).waitFor();
 await expect(filePreview).toHaveCount(0);
 assert.equal(rawSize(),beforeFile);
 await fs.writeFile(filePath,'short-file');
 // Chromium supplies a trusted File backed by this fixture path. This covers shell routing, not Finder/Explorer gesture delivery.
 const dragClient=await page.context().newCDPSession(page);
 try {
   const box=await first.locator('.terminal-host').boundingBox();
   assert.ok(box);
   const point={x:box.x+box.width/2,y:box.y+box.height/2};
   const data={items:[],files:[filePath],dragOperationsMask:1};
   for(const type of ['dragEnter','dragOver','drop'])
     await dragClient.send('Input.dispatchDragEvent',{type,...point,data});
 } finally {await dragClient.detach();}
 await expect(filePreview.locator('pre')).toHaveText('short-file');
 assert.equal(rawSize(),beforeFile);
 sessions[0].stream.write('\x1b[?2004lmode-change');
 await expect.poll(()=>first.locator('.xterm-rows').textContent()).toContain('mode-change');
 await filePreview.getByRole('button',{name:'Send to this terminal'}).click();
 await expect(filePreview).toHaveCount(0);
 assert.equal(rawSize(),beforeFile);
 sessions[0].stream.write('\x1b[?2004hmode-restored');
 await expect.poll(()=>first.locator('.xterm-rows').textContent()).toContain('mode-restored');
 await fs.writeFile(filePath,'\uFEFFfirst\tline\r\n');
 await pickFile();
 await filePreview.getByRole('button',{name:'Send to this terminal'}).click();
 await expect(filePreview).toHaveCount(0);
 assert.equal(Buffer.concat(sessions[0].raw).subarray(beforeFile).toString(),'\x1b[200~first\tline\n\x1b[201~');
 await input.press('Control+C');
 await expect.poll(rawSize).toBeGreaterThan(beforeFile+Buffer.byteLength('\x1b[200~first\tline\n\x1b[201~'));
 const beforePaste=Buffer.concat(sessions[0].raw).length;await first.getByRole('button',{name:'Paste',exact:true}).click();let paste=page.getByRole('dialog',{name:'Confirm terminal paste'});await paste.getByText('Paste into Terminal 1',{exact:true}).waitFor();assert.equal(Buffer.concat(sessions[0].raw).length,beforePaste);sessions[0].stream.write('\x1b[c');await page.waitForTimeout(200);assert.equal(sessions[0].attributes.length,1);await page.screenshot({path:join(localPath('evidence'),'d09-paste-confirmation.png')});await paste.getByRole('button',{name:'Confirm and paste',exact:true}).click();await paste.waitFor({state:'detached'});await expect.poll(()=>sessions[0].attributes.length).toBe(2);assert.ok(Buffer.concat(sessions[0].raw).toString().includes('\x1b[200~line-one\nline-two\x1b[201~'));await first.getByText('Input enabled',{exact:true}).waitFor();
 await page.getByRole('button',{name:'New terminal',exact:true}).click();const second=page.getByRole('region',{name:'Terminal 2 · PTY GUI 검사',exact:true});await second.getByText('Input enabled',{exact:true}).waitFor();await expect.poll(()=>sessions[1]?.attributes.length).toBe(1);assert.equal(fixture.metrics.authenticationRequests,2);
 await application.evaluate(({app})=>{app.__ptyClipboard.deferred=true;app.__ptyClipboard.resolve=null;});await page.locator('.console-tabs:visible').getByRole('button',{name:/Terminal 1$/}).click();await first.getByRole('button',{name:'Paste',exact:true}).click();await expect.poll(()=>application.evaluate(({app})=>Boolean(app.__ptyClipboard.resolve))).toBe(true);await page.locator('.console-tabs:visible').getByRole('button',{name:/Terminal 2$/}).click();const beforeA=Buffer.concat(sessions[0].raw).length,beforeB=Buffer.concat(sessions[1].raw).length;await application.evaluate(({app})=>{app.__ptyClipboard.resolve('target-A\nstill-A');app.__ptyClipboard.deferred=false;});paste=page.getByRole('dialog',{name:'Confirm terminal paste'});await paste.getByText('Paste into Terminal 1',{exact:true}).waitFor();await paste.getByRole('button',{name:'Confirm and paste',exact:true}).click();await paste.waitFor({state:'detached'});await expect.poll(()=>Buffer.concat(sessions[0].raw).length).toBeGreaterThan(beforeA);assert.equal(Buffer.concat(sessions[1].raw).length,beforeB);assert.ok(Buffer.concat(sessions[0].raw).toString().includes('\x1b[200~target-A\nstill-A\x1b[201~'));
 const attributes=sessions.map(value=>value.attributes.length),shells=fixture.metrics.shells;await page.waitForTimeout(300);await page.reload();await page.locator('.console-tabs:visible').getByRole('button',{name:'Terminal 1',exact:true}).click();await first.getByText('Input enabled',{exact:true}).waitFor();await page.locator('.console-tabs:visible').getByRole('button',{name:'Terminal 2',exact:true}).click();await second.getByText('Input enabled',{exact:true}).waitFor();await page.waitForTimeout(500);assert.deepEqual(sessions.map(value=>value.attributes.length),attributes);assert.equal(fixture.metrics.shells,shells);await page.locator('.console-tabs:visible').getByRole('button',{name:/Terminal 1$/}).click();await input.click();await input.pressSequentially('after-reload',{delay:20});await input.press('Enter');await expect.poll(()=>sessions[0].commands.at(-1)).toContain('after-reload');
 const minimizedStart=await page.evaluate(id=>window.sshOS.terminal.get(id),firstWindow.windowId);await page.getByRole('button',{name:'Desktop',exact:true}).click();sessions[0].stream.write('\r\nminimized-output\r\n');await expect.poll(()=>page.evaluate(async id=>(await window.sshOS.terminal.get(id)).nextOffset,firstWindow.windowId)).toBeGreaterThan(minimizedStart.nextOffset);await page.getByRole('button',{name:'Console',exact:true}).click();await expect.poll(()=>first.locator('.xterm-rows').textContent()).toContain('minimized-output');await page.screenshot({path:join(localPath('evidence'),'d09-terminal-workspace.png')});assert.ok(fixture.metrics.windowChanges.every(value=>value.cols>=2 && value.cols<=500 && value.rows>=1 && value.rows<=200));
 descriptor=await page.evaluate(id=>window.sshOS.terminal.get(id),firstWindow.windowId);assert.equal(await page.evaluate(async id=>{try{await window.sshOS.desktop.closeWindow(id);return false;}catch(error){return error.message.includes('CLOSE_CONFIRM_REQUIRED');}},firstWindow.windowId),true);await page.getByRole('button',{name:/^Close Terminal 1 tab$/}).click();let close=page.getByRole('dialog',{name:'Close terminal session'});await close.getByRole('button',{name:'Keep',exact:true}).click();await page.getByRole('button',{name:/^Close Terminal 1 tab$/}).click();close=page.getByRole('dialog',{name:'Close terminal session'});await close.getByRole('button',{name:'Close session',exact:true}).click();await first.waitFor({state:'detached'});await expect.poll(()=>page.evaluate(async id=>{try{await window.sshOS.task.previewRecordAction(id,'acknowledge');return true;}catch{return false;}},descriptor.terminalId)).toBe(true);assert.equal((await page.evaluate(id=>window.sshOS.task.inspect(id),descriptor.terminalId)).channelClosed,true);await second.getByText('Input enabled',{exact:true}).waitFor();sessions[1].stream.exit(0);sessions[1].stream.end();await second.getByText('Exit code 0 · Channel closure confirmed',{exact:true}).waitFor();await page.screenshot({path:join(localPath('evidence'),'d09-terminal-exit.png')});
 await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.task.list(0)).rows.filter(row=>row.kind==='pty').length)).toBe(2);const stored=await page.evaluate(()=>window.sshOS.task.list(0));assert.ok(stored.rows.some(row=>row.kind==='pty'&&row.phase==='result_unknown'));assert.ok(stored.rows.some(row=>row.kind==='pty'&&row.phase==='exited'));for(const name of (await fs.readdir(join(env.SSHOS_RUNTIME_ROOT,'data/receipts'))).filter(name=>name.endsWith('.json'))){const text=await fs.readFile(join(env.SSHOS_RUNTIME_ROOT,'data/receipts',name),'utf8');for(const value of ['echo fixture','line-one','target-A','"stdin"','"stdout"','"argv"'])assert.equal(text.includes(value),false);}assert.equal((await page.evaluate(()=>window.sshOS.session.list())).sessions.find(row=>row.serverId===profileId).status,'connected');assert.equal(fixture.metrics.shells,2);
 const report={status:'pass',platform:process.platform,architecture:process.arch,assertions:['actual xterm GUI over restricted main/worker SSH PTY bridge','live DA response, typed input and Ctrl+C byte with no TERM','OSC title/hyperlink/clipboard requests do not alter app identity or invoke clipboard APIs','native-gesture gate refuses unprompted clipboard read','trusted Chromium file drop and actual file picker require explicit approval, stale mode and hidden tab cancel without sending, normalized file payload reaches one PTY','multiline paste confirmation and exact bracketed bytes without added newline','automatic response held behind paste and next sequence synchronized','delayed clipboard result remains pinned to terminal1 after focus moves to terminal2','renderer reload replays output without new shell or old DA responses','Console hidden by Desktop consumes output and resizes stay within bounds','remote PTY last row fits the visible terminal above transfers at minimum window size, 125% zoom and after a Desktop round trip','confirmed terminal close yields unknown, normal exit0 remains distinct','receipts exclude input/output/argv'],limitation:'Current Mac development Electron with emulated SSH programs and test-main mocked clipboard read and foreground-focus APIs; native Finder/Explorer drag, foreground focus, vi/IME/OS clipboard and target Ubuntu/OpenSSH/platform matrix remain.'};await fs.writeFile(join(localPath('evidence'),'d09-terminal-gui.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}catch(error){if(application){try{const p=await application.firstWindow();console.error((await p.locator('body').innerText()).slice(-12000));console.error(await application.evaluate(({app,BrowserWindow})=>({inputs:app.__ptyInput,clipboard:app.__ptyClipboard,focus:BrowserWindow.getAllWindows()[0].webContents.isFocused()})));await p.screenshot({path:join(localPath('evidence'),'d09-terminal-failure.png')});}catch{}}throw error;}finally{if(application)await closeTestApplication(application);if(fixture)await fixture.close();await fs.rm(base,{recursive:true,force:true});await fs.rm(env.SSHOS_RUNTIME_ROOT,{recursive:true,force:true});}
