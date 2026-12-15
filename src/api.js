// Calls into the main process. Errors keep the code the main process gave them.
export async function call(channel, payload) {
  const reply = await window.daykey.invoke(channel, payload);
  if (!reply?.ok) {
    const error = new Error(reply?.error?.message || 'Something went wrong.');
    error.code = reply?.error?.code || 'error';
    throw error;
  }
  return reply.value;
}

export function on(event, callback) {
  return window.daykey.on(event, callback);
}
