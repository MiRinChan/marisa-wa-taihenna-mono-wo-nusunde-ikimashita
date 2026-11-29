// Decompiled ActionScript 2 from IOSYS_tohootomebayashi_loving.swf (SWF v7)

// === Main Timeline: Frame 1 (Preloader) ===
_root._quality = "best";
var a = _root.getBytesTotal();
total.text = Math.floor(a / 1024) + "KB";
var b = _root.getBytesLoaded();
loaded.text = Math.floor(b / 1024) + "KB";
var per = (b / a) * 100;
percent.text = Math.floor(per) + "%";
bar_mc._xscale = per;
if (a == b) {
    this.gotoAndStop(3);
}

// === Main Timeline: Frame 2 ===
gotoAndPlay(1);

// === Main Timeline: Frame 3 (Title / Start Screen) ===
stop();

// === Main Timeline: Frame 3648 (Ending Screen) ===
stop();

// === Sprite 441: Frame 3 ===
stop();

// === Buttons ===
// Button 7  (Quality Low):    on (release) { _root._quality = "low"; }
// Button 10 (Quality Medium): on (release) { _root._quality = "medium"; }
// Button 13 (Quality High):   on (release) { _root._quality = "high"; }
// Button 16 (Quality Best):   on (release) { _root._quality = "best"; }
// Button 30 (Start PV):       on (release) { _root.gotoAndPlay(4); }
// Button 878 (Author Site):   on (release) { getURL("http://shatyou.hp.infoseek.co.jp/toho2.html", "_blank"); }
// Button 881 (Replay PV):     on (release) { _root.gotoAndPlay(4); }
// Button 884 (IOSYS Shop):    on (release) { getURL("http://www.iosysshop.com/?pid=1572558", "_blank"); }
// Button 888 (IOSYS Site):    on (release) { getURL("http://www.iosysos.com/", "_blank"); }
// Button 891 (Google Search): on (release) { getURL("http://www.google.co.jp/search?hl=ja&rls=GGGL%2CGGGL%3A2006-38%2CGGGL%3Aja&q=%E3%82%A4%E3%82%AA%E3%82%B7%E3%82%B9&btnG=Google+%E6%A4%9C%E7%B4%A2&lr=lang_ja", "_blank"); }
