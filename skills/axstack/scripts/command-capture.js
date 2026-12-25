export function killGroup(proc, signal = 'SIGKILL') {
  try { process.kill(-proc.pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}
