import { _electron as electron,expect } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { root,localPath,runtimeEnvironment,closeTestApplication } from './environment.mjs';
import { startSSHFixture } from './fixtures/ssh-server.mjs';
const base=localPath(`fixtures/settings-${randomUUID()}`),env=runtimeEnvironment(`settings-${randomUUID()}`);Object.assign(process.env,env);const {default:executablePath}=await import('electron');let application,fixture;const shells=[];
try{
 await fs.mkdir(join(base,'etc'),{recursive:true});await fs.mkdir(join(base,'home/fixture'),{recursive:true});await fs.writeFile(join(base,'etc/os-release'),'ID=ubuntu\nVERSION_ID=24.04\n');
 fixture=await startSSHFixture(base,{shell:({accept})=>{const stream=accept(),state={stream,input:[]};shells.push(state);stream.on('data',bytes=>state.input.push(Buffer.from(bytes)));stream.write('lifecycle prompt\r\n');}});
 application=await electron.launch({executablePath,args:[`--user-data-dir=${env.SSHOS_RUNTIME_ROOT}`,root],cwd:root,env,timeout:15000});let page=await application.firstWindow();page.setDefaultTimeout(20000);await page.getByTestId('engine-state').filter({hasText:'Connection engine ready'}).waitFor();
 await application.evaluate(({safeStorage})=>{safeStorage.isAsyncEncryptionAvailable=async()=>true;safeStorage.encryptStringAsync=async()=>Buffer.from('test-ciphertext-only');safeStorage.decryptStringAsync=async()=>({result:'test-only',shouldReEncrypt:false});});
 await application.evaluate(({app})=>{const fs=process.getBuiltinModule('node:fs/promises'),path=process.getBuiltinModule('node:path'),native=fs.open,root=path.join(app.getPath('userData'),'data');app.__directorySyncFailures=0;fs.open=async function(file,flags,...rest){const handle=await native(file,flags,...rest);if(flags==='r'&&(file===root||file===path.join(root,'receipts')))handle.sync=async()=>{app.__directorySyncFailures++;throw Object.assign(new Error('SENTINEL_DIRECTORY_SYNC_DETAIL'),{code:'EINVAL'});};return handle;};});
 const profileId=await page.evaluate(async port=>{const profile=await window.sshOS.profile.create({name:'수명 검사',host:'127.0.0.1',port,username:'fixture',authentication:'password'});await window.sshOS.session.connect(profile.id,{password:'test-only',saveSecret:true});return profile.id;},fixture.port);await page.getByRole('button',{name:'Confirm fingerprint and connect'}).click();await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions.some(row=>row.sessionToken!==null))).toBe(true);
 let launcher=page.getByRole('button',{name:'Console',exact:true});await launcher.click();let first=page.getByRole('region',{name:'Terminal 1 · 수명 검사',exact:true});await first.getByText('Input enabled',{exact:true}).waitFor();const before=await page.evaluate(async()=>({runtime:await window.sshOS.lifecycle.getSnapshot(),session:(await window.sshOS.session.list()).sessions[0],window:(await window.sshOS.desktop.getWindowSnapshot()).find(row=>row.kind==='terminal')}));assert.equal(fixture.metrics.shells,1);
 await first.getByLabel('Remote terminal input').pressSequentially('SENTINEL_INPUT_SECRET',{delay:5});shells[0].stream.write('SENTINEL_OUTPUT_SECRET');
 const secondId=await page.evaluate(async port=>{const profile=await window.sshOS.profile.create({name:'같은 endpoint의 다른 프로필',host:'127.0.0.1',port,username:'fixture',authentication:'password'});await window.sshOS.session.connect(profile.id,{password:'test-only',saveSecret:false});return profile.id;},fixture.port);await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions.filter(row=>row.status==='connected').length)).toBe(2);
 await page.getByRole('button',{name:'Settings',exact:true}).click();const settings=page.getByRole('region',{name:'Settings',exact:true});await settings.getByRole('heading',{name:'Saved host fingerprints',exact:true}).waitFor();await expect(settings.locator('code')).toContainText('SHA256:');assert.equal((await page.evaluate(()=>window.sshOS.settings.get())).savedSecrets.length,1);assert.equal((await page.locator('body').innerText()).includes('test-ciphertext-only'),false);await page.screenshot({path:join(localPath('evidence'),'d11-settings-trust.png')});
 await settings.getByRole('button',{name:'Open source licenses',exact:true}).click();const licenseDialog=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'Open source licenses',exact:true})});await expect(licenseDialog.locator('pre')).toContainText('GNU AFFERO GENERAL PUBLIC LICENSE');const localNotices=await page.evaluate(()=>window.sshOS.settings.showLicenses());assert.equal(localNotices.length,17);for(const id of ['npm-xlsx','npm-pdfjs-dist','adobe-cmaps'])assert.ok(localNotices.some(row=>row.id===id));await licenseDialog.getByLabel('Document').selectOption('electron-third-party');await expect(licenseDialog.locator('pre')).toContainText('<!doctype html>');assert.equal(await licenseDialog.locator('iframe,script,img').count(),0);await licenseDialog.getByRole('button',{name:'Next',exact:true}).click();await expect(licenseDialog.getByRole('button',{name:'Previous',exact:true})).toBeEnabled();await licenseDialog.getByRole('button',{name:'Close',exact:true}).click();
 const licenseButton = settings.getByRole('button',{name:'Open source licenses',exact:true});
 await licenseButton.click();
 await expect(licenseDialog).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(licenseDialog).toHaveCount(0);
 await expect(licenseButton).toBeFocused();
 const showHidden = settings.getByRole('checkbox',{name:/hidden/i});
 await showHidden.click();
 await expect(showHidden).toBeChecked();
 await expect(showHidden).toBeFocused();
 await page.keyboard.press('Space');
 await expect(showHidden).not.toBeChecked();
 await expect(showHidden).toBeFocused();
 await application.evaluate(({app,dialog})=>{app.__settingsResponse=0;app.__settingsDialogs=[];dialog.showMessageBox=async(_owner,options)=>{app.__settingsDialogs.push(options);return {response:app.__settingsResponse,checkboxChecked:false};};});const authBefore=fixture.metrics.authenticationRequests;await settings.getByRole('button',{name:'Disconnect and remove fingerprint',exact:true}).click();await page.waitForTimeout(200);assert.equal((await page.evaluate(()=>window.sshOS.settings.get())).hostTrust.length,1);assert.equal((await page.evaluate(()=>window.sshOS.session.list())).sessions.filter(row=>row.status==='connected').length,2);
 await application.evaluate(({app})=>{app.__settingsResponse=1;});await settings.getByRole('button',{name:'Disconnect and remove saved credentials',exact:true}).click();await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.settings.get()).savedSecrets.length)).toBe(0);let sessions=(await page.evaluate(()=>window.sshOS.session.list())).sessions;assert.equal(sessions.find(row=>row.serverId===profileId).status,'disconnected');assert.equal(sessions.find(row=>row.serverId===secondId).status,'connected');assert.equal((await page.evaluate(()=>window.sshOS.settings.get())).hostTrust.length,1);assert.equal(fixture.metrics.authenticationRequests,authBefore);assert.equal((await page.evaluate(()=>window.sshOS.profile.list())).find(row=>row.id===profileId).hasSavedSecret,false);
 // A power cycle must respect deletion of a saved credential or a host pin.
 const powerFor = id => page.locator(".workspace-row")
   .filter({has:page.locator(`[data-server-id="${id}"]`)}).locator(".workspace-power");
 async function signInFromRail(id, save = false) {
   const power = powerFor(id);
   await expect(power).toHaveAttribute("data-power","off");
   await power.click();
   const ask = page.locator("dialog[open]").filter({has:page.getByLabel("Password",{exact:true})});
   await expect(ask.getByLabel("Use saved credentials")).toHaveCount(0);
   await ask.getByLabel("Password",{exact:true}).fill("test-only");
   if (save) await ask.getByLabel("Store credentials using OS encryption").check();
   await ask.getByRole("button",{name:"Connect",exact:true}).click();
 }
 await signInFromRail(profileId, true);
 await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.settings.get()).savedSecrets.length)).toBe(1);
 await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions.filter(row=>row.status==='connected').length)).toBe(2);const beforeTrustDelete=fixture.metrics.authenticationRequests;await settings.getByRole('button',{name:'Disconnect and remove fingerprint',exact:true}).click();await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.settings.get()).hostTrust.length)).toBe(0);await expect.poll(()=>page.evaluate(async()=>(await window.sshOS.session.list()).sessions.filter(row=>row.status==='disconnected').length)).toBe(2);assert.equal(fixture.metrics.authenticationRequests,beforeTrustDelete);assert.equal(fixture.metrics.shells,1);await expect(settings.getByText('No saved fingerprints',{exact:true})).toBeVisible();
 // Holding the power key must never approve a newly opened fingerprint prompt.
 const pin = page.getByRole("button",{name:"Confirm fingerprint and connect"});
 await expect(powerFor(profileId)).toHaveAttribute("data-power","off");
 await powerFor(profileId).focus();
 await page.keyboard.down("Enter");
 try {
   await expect(pin).toBeVisible();
   await page.keyboard.down("Enter");
 } finally {
   await page.keyboard.up("Enter");
 }
 await page.locator("dialog[open]").getByRole("button",{name:"Cancel",exact:true}).click({timeout:2000});
 await expect(powerFor(profileId)).toHaveAttribute("data-power","off");
 assert.equal(fixture.metrics.authenticationRequests,beforeTrustDelete);
 await signInFromRail(secondId);
 await page.getByRole('button',{name:'Confirm fingerprint and connect'}).waitFor();assert.equal(fixture.metrics.authenticationRequests,beforeTrustDelete);assert.equal((await page.evaluate(()=>window.sshOS.session.list())).challenges.length,1);await page.screenshot({path:join(localPath('evidence'),'d11-settings-renew-trust.png')});
 await expect(powerFor(secondId)).toHaveAttribute('data-power','starting');
 await page.locator("dialog[open]").getByRole("button",{name:"Cancel",exact:true}).click();
 await expect(page.getByRole('button',{name:'Confirm fingerprint and connect'})).toHaveCount(0);
 await expect(powerFor(secondId)).toHaveAttribute('data-power','off');
 assert.equal(fixture.metrics.authenticationRequests,beforeTrustDelete);
 await settings.getByRole('button',{name:'Preview diagnostics',exact:true}).click();const diagnostic=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'Diagnostics to export',exact:true})});await diagnostic.waitFor();const preview=await diagnostic.locator('pre').innerText();const parsed=JSON.parse(preview);assert.equal(parsed.schemaVersion,1);assert.ok(parsed.logs.length>0);assert.equal(parsed.logs.filter(row=>row.errorCode==='DIRECTORY_SYNC_UNAVAILABLE').length,1);assert.ok(await application.evaluate(({app})=>app.__directorySyncFailures)>1);for(const sentinel of ['SENTINEL_INPUT_SECRET','SENTINEL_OUTPUT_SECRET','SENTINEL_DIRECTORY_SYNC_DETAIL','test-only','test-ciphertext-only','127.0.0.1','fixture','/home/fixture',profileId,secondId])assert.equal(preview.includes(sentinel),false);const exportPath=join(env.SSHOS_RUNTIME_ROOT,'diagnostics-export.json');await application.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path});},exportPath);await diagnostic.getByRole('button',{name:'Choose save location',exact:true}).click();await settings.getByText('Diagnostics saved.',{exact:true}).waitFor();assert.equal(await fs.readFile(exportPath,'utf8'),preview);assert.equal((await settings.innerText()).includes(exportPath),false);const duplicate=await page.evaluate(()=>window.sshOS.settings.previewDiagnostics());assert.equal(await page.evaluate(async token=>{try{await window.sshOS.settings.exportRedactedDiagnostics(token);return false;}catch{return true;}},duplicate.token),true);assert.equal(await fs.readFile(exportPath,'utf8'),preview);const stale=await page.evaluate(()=>window.sshOS.settings.previewDiagnostics());await page.reload();await page.getByTestId('engine-state').filter({hasText:'Connection engine ready'}).waitFor();assert.equal(await page.evaluate(async token=>{try{await window.sshOS.settings.exportRedactedDiagnostics(token);return false;}catch{return true;}},stale.token),true);
 const report={status:'pass',platform:process.platform,architecture:process.arch,assertions:['directory sync unavailability recorded once without raw native details while file writes continue','fixed local project/dependency/Electron license paging renders upstream HTML as text only','saved endpoint/fingerprint shown with no public blob/ciphertext/secret value','native cancel preserves trust, sessions and task','secret removal ends only owning profile and atomically removes ciphertext/reference','trust removal ends both same-endpoint profiles and existing PTY without authentication replay','holding Enter cannot approve renewed trust or send saved credentials','diagnostics preview/export identical allowlisted JSON with no host/user/path/secrets/input/output','export refuses overwrite and stale renderer tokens'],limitation:'Native confirmation/save picker and safeStorage encryption mocked in test main; actual SSH socket/PTY/JSON used. OS vault, native dialog interaction and supported target matrix remain untested.'};await fs.writeFile(join(localPath('evidence'),'d11-settings-gui.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}catch(error){if(application){try{const page=await application.firstWindow();console.error((await page.locator('body').innerText()).slice(-10000));}catch{}}throw error;}finally{if(application)await closeTestApplication(application);if(fixture)await fixture.close();await fs.rm(base,{recursive:true,force:true});await fs.rm(env.SSHOS_RUNTIME_ROOT,{recursive:true,force:true});}
