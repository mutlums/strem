# Seedbox eklentisi (Nuvio / Stremio)

Özel tracker sonuçlarını Prowlarr'dan listeler. Bir kaynağa tıklayınca torrenti seedbox'taki
Deluge'a ekler. İndirme bitince dosyayı Filebrowser'da süreli bir paylaşım linkiyle açar ve
oynatıcı dosyayı doğrudan seedbox'tan çeker.

## Akış
1. Nuvio film/bölüm için kaynak ister → eklenti Prowlarr'da `{ImdbId:tt…}` ile arar
   (sonuç yoksa adla arar). Listede hiçbir şey indirilmez.
2. Her satır durumunu gösterir: ⚡ hazır, ⬇️ indiriliyor %X, ☁️ tıklayınca indirir.
3. Tıklama: .torrent Prowlarr üzerinden alınır (tracker yalnız seedbox'ı görür), Deluge'a eklenir.
   20 sn içinde biterse oynar; bitmezse kısa bir "Seedbox indiriyor" videosu gösterilir.
   Sonra listeyi yeniden açınca yüzde görünür, bitince ⚡ satırına tıklanır.

## Türkçe altyazı dosyası (Jellyfin / Infuse)
`TRANSLATOR_URL` ayarlıysa, eklentiyle açılan bir film ya da bölümün indirmesi bitince eklenti
çevirmen eklentisinden Türkçe altyazıyı alır ve videonun yanına `<video adı>.tr.srt` olarak yazar
(Filebrowser üzerinden). Jellyfin bunu harici altyazı olarak görür, Infuse'ta "Türkçe" çıkar.
- Her video için bir kez çeviri. Yanında zaten Türkçe altyazı varsa dokunmaz, üzerine yazmaz.
- Çeviri yarım kalırsa (uzun film) yazmaz, 5 dk / 30 dk / 6 sa sonra tekrar dener (çevirmen önbelleğinden gelir).
- Sezon paketinde sadece tıklanan bölüme yazar.
- Otomatik senkron: yazmadan önce altyazıyı videoya hizalar (alass). Videonun içinde metin altyazı varsa
  ona göre (önce İngilizce, "forced" izler atlanır), yoksa filmin sesine göre. Düşük öncelikte, sırayla çalışır.
  Hizalama başarısız olursa ya da sonuç tutarsızsa (10 dakikadan büyük kayma, eksilen satır) hizalanmamış dosya yazılır.
  Kapatmak için `SUBS_SYNC=off`. Gereken ffmpeg ve alass, depodaki `Dockerfile` ile imaja girer.
- Ek altyazı eklentisi (isteğe bağlı): `SUBS_EXTRA_ADDON_URL` herhangi bir Stremio altyazı eklentisinin linki
  (ör. kişisel Subtito linki). O zaman bir videoya iki Türkçe dosya yazılabilir; Jellyfin 10.9+ dosya adındaki
  başlığı gösterir, menüde ayırt edilirler:
  - `<video>.Subtito.tr.srt`, `<video>.Subtito2.tr.srt`: o eklentideki hazır Türkçe altyazılar, olduğu gibi (senkronlanarak).
  - `<video>.Luna.tr.srt`: çeviri. Kaynağı önce o eklentinin kendi altyazısı (önce İngilizce), yoksa çevirmenin
    kendi kaynağı (OpenSubtitles, Wyzie).
  - `SUBS_SECOND_TRACK`: `free` (varsayılan) = ikinci dosya yalnız ikinci bir hazır Türkçeden; çeviri yalnız hiç
    hazır Türkçe yoksa, video başına en çok bir çeviri. `always` = ikinci hazır Türkçe yoksa ikinci dosya
    çevirmenin kaynağından çevrilir. `off` = video başına tek dosya.
  - Var olan Türkçe dosyalara dokunulmaz, ikiye sayılır. Eski sürümle işlenmiş bir film Nuvio'da ⚡ satırına bir
    kez dokununca yeniden bakılır (eksik dosya eklenir).
  - Eklenti altyazıyı kendisi indirir ve çevirmene iç ağdan, tahmin edilemez bir adresle (`/subsrc/<id>.srt`) verir;
    kişisel link çevirmene, loglara ve durum sayfasına gitmez (yalnız alan adı görünür). Çevirmenin
    `ALLOWED_SUB_HOSTS` listesinde `nuvio-seedbox` olmalı. Kurulum: `deploy/extra-addon-update.sh`.
- Daha önce inmiş bir film için: Nuvio'da hazır (⚡) satırına bir kez dokunmak yeter.
- Altyazı da sunulur: bir başlık açıldığında eklenti, videonun yanına yazdığı Türkçe dosyaları
  `Türkçe (senkronlu…)` adlarıyla listeler; oyuncu altyazı eklentisinin senkronsuz hâli yerine bunu seçer.
- Durum: `/<ADDON_TOKEN>/status` → `subtitles`; kurulum kontrolü: `/<ADDON_TOKEN>/check` → `subtitles`.

## Güvenlik
- Bütün adresler gizli `ADDON_TOKEN` ile başlar; token yoksa 404.
- Anahtarlar sadece sunucudaki ortam değişkenlerinde. Listede ve loglarda Prowlarr linki,
  API anahtarı ya da passkey yok.
- Eklenti torrent silmez, durdurmaz (seed devam eder). Saatlik ekleme sınırı ve boş disk kontrolü var.
- HEAD isteği indirme başlatmaz.

## Çalıştırma
Node 18+, bağımlılık yok. `.env.example` değerlerini ortam değişkeni olarak ver, `npm start`.
Nuvio'ya ekle: `https://<sunucu>/<ADDON_TOKEN>/manifest.json`. Durum: `/<ADDON_TOKEN>/status`.
Test: `npm test` (sahte Prowlarr/Deluge/Filebrowser ile).
