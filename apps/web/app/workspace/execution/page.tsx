import WorkspaceHeader from '../workspace-header';
import ExecutionDesk from './execution-desk';
import '../fills/paper-desk.css';
import './execution.css';

export default function ExecutionPage() {
  return <><WorkspaceHeader fills /><main className="shell intro"><ExecutionDesk /></main></>;
}
