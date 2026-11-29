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
