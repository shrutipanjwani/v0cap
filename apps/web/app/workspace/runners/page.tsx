import WorkspaceHeader from '../workspace-header';
import RunnerDesk from './runner-desk';
import '../fills/paper-desk.css';
import '../execution/execution.css';

export default function RunnersPage() {
  return <><WorkspaceHeader fills /><main className="shell intro"><RunnerDesk /></main></>;
}
