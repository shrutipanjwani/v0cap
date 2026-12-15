import Approval from '../approval';
import AccessScene from '../access-scene';
import '../approval.css';

export default async function Connect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <div className="approval-surface"><AccessScene/><Approval id={id}/></div>;
}
