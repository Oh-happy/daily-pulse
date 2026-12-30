export function todoView(view: string | null, calendar: string | null) {
  return { compact: view !== 'cards', calendar: calendar !== 'hidden' };
}
export function readTodoView() {
  try {
    return todoView(localStorage.getItem('todo.view'), localStorage.getItem('todo.calendar'));
  } catch {
    return todoView(null, null);
  }
}
export function saveTodoView(value: ReturnType<typeof todoView>) {
  try {
    localStorage.setItem('todo.view', value.compact ? 'list' : 'cards');
    localStorage.setItem('todo.calendar', value.calendar ? 'visible' : 'hidden');
  } catch {}
}
