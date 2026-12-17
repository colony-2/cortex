import { useState } from 'react';
import { Button } from 'antd';
import { CancelJobIcon } from './JobActionIcons';
import JobActionDialog, { type JobActionJob } from './JobActionDialog';

interface Props {
  projectId: string;
  jobId: string;
  job?: JobActionJob;
  disabled?: boolean;
  iconOnly?: boolean;
  onCancelled: () => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
}

export default function CancelJobButton({ projectId, jobId, job, disabled, iconOnly, onCancelled, onBusyChange }: Props) {
  const [open, setOpen] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  return <>
    {iconOnly ? <CancelJobIcon disabled={disabled || cancelled} onClick={() => setOpen(true)} /> : <Button danger disabled={disabled || cancelled} onClick={() => setOpen(true)}>Cancel job</Button>}
    {open && <JobActionDialog projectId={projectId} jobIds={[jobId]} job={job} action="cancel" disabled={disabled}
      onClose={() => setOpen(false)} onBusyChange={onBusyChange}
      onComplete={async () => { setCancelled(true); await onCancelled(); }} />}
  </>;
}
