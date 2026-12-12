import WorkspaceHeader from '../workspace-header';
import PaperDesk from './paper-desk';
import './paper-desk.css';

export default function FillsPage() {
  return <>
    <WorkspaceHeader fills />
    <main className="shell intro"><PaperDesk /></main>
  </>;
}
