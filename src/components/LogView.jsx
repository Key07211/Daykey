import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { useT } from '../i18n.js';

const ACTIONS = {
  list: ['查看列表', 'listed'], fill: ['代填', 'filled'], copy: ['复制', 'copied'], run: ['注入命令', 'ran a command'],
  read: ['读明文', 'read as text'], propose: ['新建条目', 'saved new'], status: ['查看状态', 'status'],
};
const RESULTS = { ok: ['完成', 'done'], denied: ['拒绝', 'declined'], error: ['失败', 'failed'] };
const AGENTS = { browser: 'Daykey', claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cli: 'daykey run' };

// 取用记录: kept inside the encrypted vault, never with a secret in it.
export function LogView({ state }) {
  const t = useT();
  const [items, setItems] = useState([]);
  useEffect(() => { call('log:list').then(setItems).catch(() => {}); }, [state]);
  if (!items.length) return <div className="empty">{t('还没有 agent 来取用过。', 'No agent has asked for anything yet.')}</div>;
  return (
    <table className="table">
      <thead>
        <tr><th>{t('时间', 'Time')}</th><th>agent</th><th>{t('做了什么', 'Action')}</th><th>{t('条目', 'Entry')}</th><th>{t('结果', 'Result')}</th><th>{t('详情', 'Detail')}</th></tr>
      </thead>
      <tbody>
        {items.map((item, index) => (
          <tr key={item.at + index}>
            <td className="small">{new Date(item.at).toLocaleString()}</td>
            <td>{AGENTS[item.agent] || item.agent}</td>
            <td>{ACTIONS[item.action] ? t(...ACTIONS[item.action]) : item.action}</td>
            <td>{item.title || '—'}</td>
            <td className={item.result === 'ok' ? '' : 'error'}>{RESULTS[item.result] ? t(...RESULTS[item.result]) : item.result}</td>
            <td className="small mono muted">{item.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
