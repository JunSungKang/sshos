import {_electron as electron,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {root,localPath,runtimeEnvironment,closeTestApplication} from './environment.mjs';
import {startSSHFixture} from './fixtures/ssh-server.mjs';
const base=localPath(`fixtures/text-edit-${randomUUID()}`),env=runtimeEnvironment(`text-edit-${randomUUID()}`),pictures=localPath('evidence/text-edit');
Object.assign(process.env,env);const {default:executablePath}=await import('electron');let application,fixture;
const homePath=join(base,'home/fixture'),path=join(homePath,'edit.txt'),original='\ufeff\ufefforiginal 한글\r\nsecond line\r\n',changed='\ufeffeditor-canary Edit\nsecond line\n';
const shells=[];
try{
 await fs.mkdir(join(base,'etc'),{recursive:true});await fs.mkdir(homePath,{recursive:true});await fs.writeFile(join(base,'etc/os-release'),'ID=ubuntu\nVERSION_ID=24.04\n');await fs.writeFile(path,original,{mode:0o640});
 await fs.writeFile(join(homePath,'sleep.txt'),'original');
 fixture=await startSSHFixture(base,{atomicRename:true,shell:({accept})=>{const channel=accept(),state={closed:false};shells.push(state);channel.write('fixture shell\r\n$ ');channel.on('data',bytes=>channel.write(bytes));channel.on('close',()=>{state.closed=true;});}});
 application=await electron.launch({executablePath,args:[`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`,root],cwd:root,env,timeout:20000});const page=await application.firstWindow();page.setDefaultTimeout(20000);
 await page.getByTestId('engine-state').filter({hasText:'Connection engine ready'}).waitFor();
 const png=await application.evaluate(({nativeImage})=>{const bytes=Buffer.from([8,127,120,255]);return nativeImage.createFromBitmap(Buffer.concat(Array.from({length:16*12},()=>bytes)),{width:16,height:12}).toPNG().toString('base64');});
 const jpeg=await application.evaluate(({nativeImage},png)=>nativeImage.createFromBuffer(Buffer.from(png,'base64')).toJPEG(95).toString('base64'),png);
 const webp=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=16;c.height=12;c.getContext('2d').fillRect(0,0,16,12);return c.toDataURL('image/webp').split(',')[1];});
 for(const [name,bytes]of [['picture.png',png],['picture.JPG',jpeg],['picture.jpeg',jpeg],['picture.webp',webp]])await fs.writeFile(join(homePath,name),Buffer.from(bytes,'base64'));
 await page.evaluate(async port=>{const p=await window.sshOS.profile.create({name:'Editor fixture',host:'127.0.0.1',port,username:'fixture',authentication:'password'});await window.sshOS.session.connect(p.id,{password:'test-only',saveSecret:false});},fixture.port);await page.getByRole('button',{name:'Confirm fingerprint and connect'}).click();
 const home=page.locator('.desktop-home:visible');await home.getByText('edit.txt',{exact:true}).dblclick();const viewer=page.getByRole('region',{name:'Text / edit.txt · Editor fixture',exact:true});
 await viewer.getByLabel('Viewer read status').filter({hasText:'Read-only'}).waitFor();await expect(viewer.getByRole('textbox',{name:'Text editor contents'})).toHaveCount(0);
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 await expect(page.locator('.navigation-window:visible')).toHaveCount(1);
 await page.locator('.taskbar button').filter({hasText:'edit.txt'}).click();
 await expect(page.locator('.navigation-window:visible')).toHaveCount(0);
 await expect(viewer).toBeFocused();
 const sourceFile = join(base, 'external-drop.txt');
 await fs.writeFile(sourceFile, '🎯\r\n');
 const location = await viewer.locator('pre[data-text-start="0"]').evaluate(pre => {
   const range = document.createRange();
   range.setStart(pre.firstChild, 4); range.collapse(true);
   const r = range.getBoundingClientRect();
   return {x:r.x + 0.1, y:r.y + r.height / 2};
 });
 const nativeDrag = await page.context().newCDPSession(page);
 const drag = async (point) => {
   const data = {items:[],files:[sourceFile],dragOperationsMask:1};
   for (const type of ['dragEnter','dragOver','drop'])
     await nativeDrag.send('Input.dispatchDragEvent', {type, ...point, data});
 };
 await drag(location);
 await viewer.getByRole('button',{name:'Switch to edit mode and insert here'}).click();
 const draggedEditor = viewer.getByRole('textbox',{name:'Text editor contents'});
 const nativeBaseline = '\ufefforiginal 한글\nsecond line\n';
 await expect(draggedEditor).toHaveValue(nativeBaseline.slice(0,4) + '🎯\n' + nativeBaseline.slice(4));
 const area = await draggedEditor.boundingBox();
 await drag({x:area.x + 20, y:area.y + 22});
 await expect(draggedEditor).toHaveValue('🎯\n' + nativeBaseline.slice(0,4) + '🎯\n' + nativeBaseline.slice(4));
 await nativeDrag.detach();
 assert.equal(await fs.readFile(path,'utf8'), original);
 await viewer.getByRole('button',{name:'Cancel editing',exact:true}).click();
 await viewer.getByRole('button',{name:'Discard changes',exact:true}).click();
 const chooseText = async (name, text) => {
   const localFile = join(base, 'insert.txt');
   await fs.writeFile(localFile, text);
   const chooser = page.waitForEvent('filechooser');
   await viewer.getByRole('button', {name}).click();
   await (await chooser).setFiles(localFile);
 };
 await chooseText('Insert file at start…', '\ufeff');
 await expect(viewer.getByLabel('Viewer read status')).toHaveText('The text file is empty.');
 await chooseText('Insert file at start…', '로컬🙂\r\n');
 await viewer.getByRole('button',{name:'Switch to edit mode and insert here'}).click();
 const dropEditor = viewer.getByRole('textbox',{name:'Text editor contents'});
 const baseline = '\ufefforiginal 한글\nsecond line\n';
 await expect(dropEditor).toHaveValue('로컬🙂\n' + baseline);
 const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
 await dropEditor.press(undoKey);
 await expect(dropEditor).toHaveValue(baseline);
 await dropEditor.press('m');
 await expect(dropEditor).toHaveValue('m' + baseline);
 await chooseText('Insert file at cursor…', 'drop');
 await expect(dropEditor).toHaveValue('mdrop' + baseline);
 await dropEditor.press(undoKey);
 await expect(dropEditor).toHaveValue('m' + baseline);
 await dropEditor.press(undoKey);
 await expect(dropEditor).toHaveValue(baseline);
 assert.equal(await fs.readFile(path,'utf8'), original);
 // A pending file read must never insert text into the active input of a different dialog.
 await page.evaluate(() => {
   const originalRead = Blob.prototype.arrayBuffer;
   Blob.prototype.arrayBuffer = async function () {
     Blob.prototype.arrayBuffer = originalRead;
     await new Promise(resolve => {window.__releaseViewerRead = resolve;});
     return originalRead.call(this);
   };
 });
 await chooseText('Insert file at cursor…','late-file-input');
 await page.waitForFunction(() => typeof window.__releaseViewerRead === 'function');
 await page.getByRole('button',{name:'Servers',exact:true}).click();
 await page.getByRole('button',{name:'Add server',exact:true}).click();
 const profileDialog = page.getByRole('dialog',{name:'Add server',exact:true});
 const otherInput = profileDialog.getByRole('textbox',{name:'Server name',exact:true});
 await otherInput.fill('keep this profile draft');
 await page.evaluate(() => {window.__releaseViewerRead(); delete window.__releaseViewerRead;});
 await page.waitForFunction(() => document.activeElement?.value !== 'keep this profile draft' ||
   document.querySelector('.viewer-status')?.textContent.includes('The input target changed.'));
 await expect(otherInput).toHaveValue('keep this profile draft');
 await expect(otherInput).toBeFocused();
 await expect(page.locator('.viewer-status')).toContainText('The input target changed.');
 await profileDialog.getByRole('button',{name:'Close connection settings'}).click();
 await page.getByRole('button',{name:'Desktop',exact:true}).click();
 await expect(dropEditor).toHaveValue(baseline);
 await viewer.getByRole('button',{name:'Cancel editing',exact:true}).click();
 await viewer.getByRole('button',{name:'Edit',exact:true}).click();const editor=viewer.getByRole('textbox',{name:'Text editor contents'});await expect(editor).toHaveValue('\ufefforiginal 한글\nsecond line\n');await expect(editor).toBeFocused();
 assert.equal(await editor.evaluate(node=>node.selectionStart),0);
 await page.keyboard.type('X');
 await expect(editor).toHaveValue('X' + baseline);
 const cancelEdit = viewer.getByRole('button',{name:'Cancel editing',exact:true});
 await cancelEdit.click();
 const discardPrompt = page.getByRole('dialog',{name:'Confirm canceling edits'});
 await expect(discardPrompt).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(editor).toBeFocused();
 assert.equal(await editor.evaluate(node=>node.selectionStart),1);
 await cancelEdit.click();
 await discardPrompt.getByRole('button',{name:'Keep editing'}).click();
 await expect(editor).toBeFocused();
 await expect(editor).toHaveValue('X' + baseline);
 await editor.press(undoKey);
 await expect(editor).toHaveValue(baseline);
 await editor.fill(changed);const geometry=await editor.evaluate(element=>{const style=getComputedStyle(element);return {height:element.getBoundingClientRect().height,viewport:element.parentElement.getBoundingClientRect().height,paddingTop:style.paddingTop,paddingLeft:style.paddingLeft};});assert.ok(geometry.height>=120 && Math.abs(geometry.height-geometry.viewport)<=2, JSON.stringify(geometry));assert.equal(geometry.paddingTop,'16px');assert.equal(geometry.paddingLeft,'20px');await expect(viewer.locator('.editor-gutter')).toContainText('2');await editor.press(process.platform==='darwin'?'Meta+ArrowUp':'Control+Home');await expect(viewer.locator('.document-caret')).toContainText('Line 1, column 1');assert.equal(await fs.readFile(path,'utf8'),original);assert.equal(fixture.metrics.writes,0);
 await page.getByRole('button',{name:'Console',exact:true}).click();
 await page.getByRole('button',{name:'Desktop',exact:true}).click();
 await page.getByRole('button',{name:'Deselect server'}).click();
 await page.locator('.server-workspace').filter({hasText:'Editor fixture'}).click();
 await expect(editor).toHaveValue(changed);
 await expect(viewer.getByRole('button',{name:'Save',exact:true})).toBeEnabled();
 assert.equal(await fs.readFile(path,'utf8'),original);
 await page.getByRole('button',{name:'Close Text / edit.txt · Editor fixture',exact:true}).click();const close=page.getByRole('dialog',{name:'Confirm closing text editor'});await close.getByRole('button',{name:'Keep editing'}).click();
 await expect(editor).toBeFocused();await expect(editor).toHaveValue(changed);
 await application.evaluate(({app,dialog})=>{app.__nativeDialog=dialog.showMessageBox;dialog.showMessageBox=async(...args)=>{app.__editQuitPrompt=args.at(-1);return {response:0,checkboxChecked:false};};app.quit();});await expect.poll(()=>application.evaluate(({app})=>app.__editQuitPrompt?.detail ?? '')).toContain('Text documents being edited: 1');await expect(editor).toHaveValue(changed);await application.evaluate(({app})=>{app.__editQuitPrompt=null;});
 await page.getByRole('button',{name:/^Disconnect from Editor fixture/}).click();
 await expect.poll(()=>application.evaluate(({app})=>app.__editQuitPrompt?.detail ?? '')).toContain('Text documents being edited: 1');
 assert.equal(await application.evaluate(({app})=>app.__editQuitPrompt.title),'Disconnect from server');
 await expect(editor).toHaveValue(changed);
 await application.evaluate(({app,dialog})=>{dialog.showMessageBox=app.__nativeDialog;});
 await page.screenshot({path:join(pictures,'editing.png')});await viewer.getByRole('button',{name:'Save',exact:true}).click();
 await expect.poll(()=>fs.readFile(path,'utf8')).toBe('\ufeff'+changed.replaceAll('\n','\r\n'));await viewer.getByLabel('Viewer read status').filter({hasText:'Read-only'}).waitFor();assert.equal((await fs.stat(path)).mode&0o777,0o640);assert.equal(fixture.metrics.renames,1);assert.equal((await fs.readdir(homePath)).some(name=>name.startsWith('.sshos-edit-')),false);
 const tasks=await page.evaluate(()=>window.sshOS.task.list(0));assert.ok(tasks.rows.some(row=>row.operation==='edit' && row.phase==='completed'));
 await viewer.getByRole('button',{name:'Edit',exact:true}).click();await editor.fill('my unsaved draft\n');await fs.writeFile(path,'external change\n');await viewer.getByRole('button',{name:'Save',exact:true}).click();await viewer.getByRole('alert').getByText('The source file changed after selection.',{exact:true}).waitFor();await expect(editor).toHaveValue('my unsaved draft\n');assert.equal(await fs.readFile(path,'utf8'),'external change\n');assert.equal(fixture.metrics.renames,1);
 await viewer.getByRole('button',{name:'Cancel editing',exact:true}).click();await page.getByRole('dialog',{name:'Confirm canceling edits'}).getByRole('button',{name:'Discard changes'}).click();await viewer.getByRole('button',{name:'Reload',exact:true}).click();await viewer.getByRole('textbox',{name:'Text content'}).getByText('external change',{exact:true}).waitFor();await viewer.getByRole('button',{name:'Edit',exact:true}).click();await editor.fill('discard this draft');await page.getByRole('button',{name:'Close Text / edit.txt · Editor fixture',exact:true}).click();await page.getByRole('dialog',{name:'Confirm closing text editor'}).getByRole('button',{name:'Discard and close',exact:true}).click();await viewer.waitFor({state:'detached'});assert.equal(await fs.readFile(path,'utf8'),'external change\n');
 for(const name of ['picture.png','picture.JPG','picture.jpeg','picture.webp']){await home.getByText(name,{exact:true}).dblclick();const image=page.getByRole('region',{name:`Image / ${name} · Editor fixture`,exact:true});await image.getByLabel('Viewer read status').filter({hasText:'Read-only'}).waitFor();assert.equal(await image.getByRole('img').getAttribute('width'),'16');assert.equal(await image.getByRole('img').getAttribute('height'),'12');await page.getByRole('button',{name:`Close Image / ${name} · Editor fixture`,exact:true}).click();}
 await page.getByRole('button',{name:'Console',exact:true}).click();await page.locator('.console-workspace:visible').getByText('Input enabled',{exact:true}).waitFor();await page.locator('.console-tabs:visible').getByRole('button',{name:'New terminal',exact:true}).click();await expect.poll(()=>shells.length).toBe(2);await page.locator('.console-workspace:visible').getByText('Input enabled',{exact:true}).waitFor();
 const active=await page.locator('.console-workspace:visible').getAttribute('data-terminal-window-id');await expect(page.getByRole('button',{name:'Close Terminal',exact:true})).toHaveCount(0);const inactive=page.locator('.console-tabs:visible .console-tab[data-active=false]');await inactive.getByRole('button',{name:'Close Terminal 1 tab',exact:true}).click();let prompt=page.getByRole('dialog',{name:'Close terminal session'});await prompt.getByRole('button',{name:'Close session',exact:true}).click();await prompt.waitFor({state:'detached'});await expect(page.locator('.console-workspace:visible')).toHaveAttribute('data-terminal-window-id',active);await expect.poll(()=>shells[0].closed).toBe(true);assert.equal(shells[1].closed,false);
 await page.screenshot({path:join(pictures,'tab-close.png')});await page.locator('.console-tabs:visible').getByRole('button',{name:'Close Terminal 2 tab',exact:true}).click();prompt=page.getByRole('dialog',{name:'Close terminal session'});await prompt.getByRole('button',{name:'Keep',exact:true}).click();assert.equal(shells[1].closed,false);await page.locator('.console-tabs:visible').getByRole('button',{name:'Close Terminal 2 tab',exact:true}).click();await page.getByRole('dialog',{name:'Close terminal session'}).getByRole('button',{name:'Close session',exact:true}).click();await expect.poll(()=>shells[1].closed).toBe(true);await expect(page.locator('.console-workspace')).toHaveCount(0);await expect(page.getByRole('button',{name:'Open terminal',exact:true})).toBeVisible();assert.equal(shells.length,2);
 for(const name of (await fs.readdir(join(env.SSHOS_RUNTIME_ROOT,'data/receipts'))).filter(name=>/\.json(?:\.bak)?$/u.test(name))){const raw=await fs.readFile(join(env.SSHOS_RUNTIME_ROOT,'data/receipts',name),'utf8');assert.equal(raw.includes('editor-canary'),false);}
 await page.getByRole('button',{name:'Desktop',exact:true}).click();
 await home.getByText('sleep.txt',{exact:true}).dblclick();
 const sleepViewer=page.getByRole('region',{name:'Text / sleep.txt · Editor fixture',exact:true});
 await sleepViewer.getByRole('button',{name:'Edit',exact:true}).click();
 const draft=sleepViewer.getByRole('textbox',{name:'Text editor contents'});
 await draft.fill('draft kept after sleep');
 await application.evaluate(({powerMonitor})=>powerMonitor.emit('suspend'));
 await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions[0].status)).toBe('disconnected');
 await application.evaluate(({powerMonitor})=>powerMonitor.emit('resume'));
 await expect(draft).toHaveJSProperty('readOnly',true);
 const server = await page.evaluate(async () => (await window.sshOS.profile.list())[0].id);
 for (const action of ['hide', 'delete']) {
   const blocked = await page.evaluate(async ({ server, action }) => {
     try {
       if (action === 'hide') await window.sshOS.profile.setHidden(server, true);
       else await window.sshOS.profile.delete(server);
     } catch (error) {
       return error.message.includes('PROFILE_BUSY');
     }
     return false;
   }, { server, action });
   assert.equal(blocked, true, action + ' must preserve retained drafts');
   await expect(draft).toBeVisible();
   await expect(draft).toHaveValue('draft kept after sleep');
 }
 await application.evaluate(({app,dialog})=>{
   dialog.showMessageBox=async(...args)=>{
     app.__resumePrompt=args.at(-1);
     return {response:0,checkboxChecked:false};
   };
   app.quit();
 });
 await expect.poll(()=>application.evaluate(({app})=>app.__resumePrompt?.detail ?? '')).toContain('Text documents being edited: 1');
 await expect(draft).toHaveValue('draft kept after sleep');
 const report={status:'pass',checks:['read-only default and explicit editing','CDP file drop into virtual reader and textarea at pointed offsets','native picker inserts as one undo with prior typing preserved','editor fills viewport with comfortable padding','zero writes until Save','BOM plus leading U+FEFF body/CRLF/mode preserved','completed durable edit record without text contents','conflict preserves external file and draft','discard and close confirmation','native quit and disconnect warn about editing','sleep preserves the draft and quit warning','Desktop PNG/JPG/JPEG/WebP dimensions','inactive tab close leaves current PTY untouched','active tab close confirmation can cancel; final tab closes without creating a replacement PTY'],limitation:'Current-host development Electron/loopback fixture; no native targets or real Ubuntu/OpenSSH acceptance.'};await fs.writeFile(join(pictures,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}catch(error){if(application)await (await application.firstWindow()).screenshot({path:join(pictures,'failure.png')}).catch(()=>{});throw error;}finally{if(application)await closeTestApplication(application);if(fixture)await fixture.close();await fs.rm(base,{recursive:true,force:true});await fs.rm(env.SSHOS_RUNTIME_ROOT,{recursive:true,force:true});}
