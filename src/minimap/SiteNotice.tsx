interface Props {
  // names of the sites still turned off, e.g. ["claude", "gemini"]
  sites: string[];
  onTurnOn: () => void;
  onNeverShow: () => void;
}

// card on chatgpt pointing users at the optional sites they haven't turned
// on. the content script can't request permissions itself, so "turn on"
// opens the settings where the site toggles make the request.
export function SiteNotice({ sites, onTurnOn, onNeverShow }: Props) {
  const list = sites.length > 1 ? `${sites.slice(0, -1).join(", ")} and ${sites[sites.length - 1]}` : sites[0];
  return (
    <div className="scan-offer" role="dialog" aria-label="chatmap on other sites">
      <div className="scan-offer-title">chatmap works on {list} too</div>
      <div className="scan-offer-desc">
        turn it on in settings. chrome will ask you to allow access first.
      </div>
      <div className="scan-offer-actions">
        <button type="button" className="scan-offer-btn-primary" onClick={onTurnOn}>
          turn on
        </button>
        <button type="button" className="scan-offer-btn-text" onClick={onNeverShow}>
          don't show again
        </button>
      </div>
    </div>
  );
}
