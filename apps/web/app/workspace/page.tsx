import ThesisPanel from '../thesis-panel';
import WorkspaceHeader from './workspace-header';

export default function Workspace() {
  return <>
    <WorkspaceHeader />
    <main className="shell intro"><ThesisPanel /></main>
  </>;
}
