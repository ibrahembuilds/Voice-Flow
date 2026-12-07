// "Works as soon as I open my laptop."
// Logging in is covered by the standard Run entry (app.setLoginItemSettings). But opening the lid
// usually wakes the PC from sleep without a new login, so if Voice Flow was closed or crashed it
// would not come back. A per-user scheduled task starts it (hidden, in the tray) when the PC is
// unlocked or wakes up. If Voice Flow is already running, the new copy exits at once.
import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WAKE_TASK = 'Voice Flow (wake)';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An event-log trigger, written as the escaped XML query Task Scheduler expects. */
function eventTrigger(provider: string, eventId: number) {
  const query = `<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name='${provider}'] and EventID=${eventId}]]</Select></Query></QueryList>`;
  return `    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>${esc(query)}</Subscription>
      <Delay>PT3S</Delay>
    </EventTrigger>`;
}

function taskXml(exe: string, user: string) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts Voice Flow in the tray when you unlock or wake your PC, if it is not already running. Turn off "Start Voice Flow when Windows starts" in Voice Flow to remove this.</Description>
  </RegistrationInfo>
  <Triggers>
    <SessionStateChangeTrigger>
      <Enabled>true</Enabled>
      <StateChange>SessionUnlock</StateChange>
      <UserId>${esc(user)}</UserId>
    </SessionStateChangeTrigger>
${eventTrigger('Microsoft-Windows-Power-Troubleshooter', 1)}
${eventTrigger('Microsoft-Windows-Kernel-Power', 507)}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${esc(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${esc(exe)}</Command>
      <Arguments>--hidden</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

function schtasks(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) =>
    execFile('schtasks', args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}`.trim() })),
  );
}

/** Creates or removes the wake task. Only for the installed app, never for development builds. */
export async function applyWakeTask(enabled: boolean): Promise<boolean> {
  if (!app.isPackaged || process.platform !== 'win32') return false;
  if (!enabled) {
    await schtasks(['/Delete', '/TN', WAKE_TASK, '/F']);
    return true;
  }
  const user = `${process.env.USERDOMAIN || os.hostname()}\\${process.env.USERNAME || os.userInfo().username}`;
  const file = path.join(os.tmpdir(), `voiceflow-task-${process.pid}.xml`);
  // Task Scheduler expects UTF-16 with a byte-order mark.
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(process.execPath, user), 'utf16le')]));
  try {
    const r = await schtasks(['/Create', '/TN', WAKE_TASK, '/XML', file, '/F']);
    if (!r.ok) console.warn('[autostart] could not create the wake task:', r.out);
    return r.ok;
  } finally {
    fs.rm(file, { force: true }, () => undefined);
  }
}
