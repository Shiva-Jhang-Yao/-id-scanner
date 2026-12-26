// 長按 App 圖示的捷徑（manifest.json 的 shortcuts）：用網址的 ?action=… 告訴 App 要做什麼。
// 瀏覽器規定要有人點按才能打開相機，所以捷徑只能帶到對的畫面

const getAction = url => new URL(url).searchParams.get('action');

export function createShortcuts() {
    const initialUrl = window.location.href;
    const initialAction = getAction(initialUrl);
    if (initialAction) { // 用過就拿掉，重新整理時才不會再做一次
        const url = new URL(initialUrl);
        url.searchParams.delete('action');
        window.history.replaceState(window.history.state, '', url);
    }

    return {
        initialAction,
        // App 已經開著時按捷徑：不重新載入，直接執行 run(action)
        listen(run) {
            let isFirst = true;
            window.launchQueue?.setConsumer(({ targetURL }) => {
                const isInitial = isFirst && targetURL === initialUrl; // 就是這次開啟，已經處理過了
                isFirst = false;
                const action = targetURL && !isInitial && getAction(targetURL);
                if (action) run(action);
            });
        }
    };
}
