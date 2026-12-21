// When the editor throws while drawing a project (an edit.json with something Studio can't read), the
// rest of Studio (the project picker, Ideas, the chat) keeps working, and this says what went wrong.
// It tries again when that project's edit.json changes on disk (a fix by hand or by Claude), when the
// event stream reconnects, and on "Try again". Another project gets a fresh editor (App keys this by
// project).
//
// Meanwhile the chat still knows where you are: the [studio] line names the project and what failed,
// and a stand-in editor lets a chat turn on that project be tracked and undone (its undo writes the
// copy from before the turn to disk, unless the file is no longer the one the undo was decided on, and
// the editor tries again on that file).
import React from 'react';
import {HttpError, api, onEvent} from '../api.ts';
import {editorFailed, type EditorHandle} from './EditView.tsx';

type Props = {project: string; children: React.ReactNode; setContext: (c: string) => void; standIn: (h: EditorHandle | null) => void};

export class EditorBoundary extends React.Component<Props, {error: Error | null}> {
  state: {error: Error | null} = {error: null};
  private off: (() => void) | null = null;
  static getDerivedStateFromError(error: unknown) {
    return {error: error instanceof Error ? error : new Error(String(error))};
  }
  // Runs before the failed editor's effect cleanups, so the flag is up by the time its cleanup looks.
  componentDidCatch(e: unknown) {
    console.error('editor failed', e);
    const {project, setContext, standIn} = this.props;
    editorFailed.add(project);
    const message = e instanceof Error ? e.message : String(e);
    setContext(`view=edit project=${project} file=videos/${project}/edit.json | the editor can't show this project: ${message} | nothing selected`);
    standIn({
      project,
      flush: async () => {},
      current: () => null,
      restore: async (doc, base) => {
        try {
          await api.saveEdit(project, doc, base);
        } catch (e) {
          if (e instanceof HttpError && e.status === 409) throw new Error("edit.json changed on disk, and this undo hadn't seen that change. Click it again to see what the undo would take back now");
          throw e;
        }
      },
      canLeave: () => true,
      catchUp: async () => {},
    });
  }
  private retry = () => {
    editorFailed.delete(this.props.project);
    this.props.standIn(null);
    this.setState({error: null});
  };
  componentDidMount() {
    this.off = onEvent((ev) => {
      if (this.state.error && ((ev.type === 'file' && ev.path === `${this.props.project}/edit.json`) || ev.type === 'resync')) this.retry();
    });
  }
  componentWillUnmount() {
    this.off?.();
    if (this.state.error) {
      editorFailed.delete(this.props.project);
      this.props.standIn(null);
    }
  }
  render() {
    const {error} = this.state;
    if (!error) return this.props.children;
    return (
      <div className="empty editor-failed" data-editor-failed>
        <p>
          <b>Studio can't show {this.props.project}:</b> {error.message}
        </p>
        <p>Check the project’s edit.json or undo the most recent change. The editor will try again when the file changes.</p>
        <button onClick={this.retry}>Try again</button>
      </div>
    );
  }
}
