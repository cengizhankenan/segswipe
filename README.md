# SegSwipe — segmentasyon verisini ekipçe kaydırarak ayıklama

SegSwipe, segmentasyon örneklerini ekip olarak tek tek gözden geçirmek için yapılmış küçük bir web uygulaması. Her örnekte görüntünün üstüne maske renkli olarak bindirilir:

| Hareket | Klavye | Düğme | Anlamı |
|---|---|---|---|
| **Sola kaydır** | `←` | ✗ | KÖTÜ (maske hatalı) |
| **Sağa kaydır** | `→` | ✓ | İYİ |
| **Yukarı kaydır** | `↑` | ? | EMİN DEĞİLİM |
| | `Z` / `Ctrl+Z` | ↶ | Son kararı geri al |
| | `M` | | Maskeyi aç/kapa |
| | `L` | 🏆 | Canlı sıralama panelini aç/kapa |
| | `Esc` / `0` | | Yakınlaştırmayı sıfırla |

Yakınlaştırmak için iki parmakla sıkıştır, çift dokun ya da fare tekerleğini kullan. Yakınlaştırılmışken kaydırınca görüntü kayar, oy verilmez.

Herkes kendi telefonundan veya bilgisayarından girer. Aynı anda iki kişiye aynı örnek düşmez. "2 kişi oylasın" modunda her örneğe iki farklı kişi bakar; oylar uyuşmazsa örnek **anlaşmazlık** listesine düşer ve yönetim sayfasında karara bağlanır.

---

## İçindekiler

1. [Nasıl çalışır (kısaca)](#1-nasıl-çalışır-kısaca)
2. [Gerekenler](#2-gerekenler)
3. [Supabase projesini aç](#3-supabase-projesini-aç)
4. [Veritabanı şemasını kur](#4-veritabanı-şemasını-kur)
5. [Anahtarları al ve `.env.local` dosyasını yaz](#5-anahtarları-al-ve-envlocal-dosyasını-yaz)
6. [Uygulamayı kendi bilgisayarında çalıştır](#6-uygulamayı-kendi-bilgisayarında-çalıştır)
7. [Veri setini yükle](#7-veri-setini-yükle)
8. [Vercel'e yayınla](#8-vercele-yayınla)
9. [Ekibe dağıt ve kullan](#9-ekibe-dağıt-ve-kullan)
10. [Yönetim sayfası (`/admin`)](#10-yönetim-sayfası-admin)
11. [Sonuçları al: `export_results.py`](#11-sonuçları-al-export_resultspy)
12. [Supabase hesabı olmadan yerelde deneme ve testler](#12-supabase-hesabı-olmadan-yerelde-deneme-ve-testler)
13. [Sorun giderme](#13-sorun-giderme)
14. [Teknik notlar](#14-teknik-notlar)

---

## 1. Nasıl çalışır (kısaca)

```
 Senin bilgisayarın                      İnternet
 ┌──────────────────────┐   yükleme    ┌───────────────────────────┐
 │ sam3_cikti_v4/       │ ───────────▶ │ Supabase                  │
 │ upload_dataset.py    │              │  • Storage: görüntü+maske │
 └──────────────────────┘              │  • Postgres: örnekler,    │
                                       │    oylar, kilitler        │
 Ekip (telefon/PC)                     └─────────────▲─────────────┘
 ┌──────────────┐   şifreli cookie   ┌──────────────┴─────────────┐
 │ Tarayıcı     │ ◀────────────────▶ │ Vercel (Next.js sunucusu)  │
 └──────────────┘                    │ gizli anahtar sadece burada│
                                     └────────────────────────────┘
```

- Görüntüler site üzerinden yüklenmez. `scripts/upload_dataset.py` bunları doğrudan Supabase Storage'a yükler.
- Tarayıcı Supabase'e hiç doğrudan bağlanmaz. Bütün işlemler Vercel'deki sunucu üzerinden geçer; gizli anahtar yalnızca orada durur. Görseller 1 saat geçerli, imzalı linklerle gelir.

## 2. Gerekenler

| Ne | Neden | Kontrol |
|---|---|---|
| **Node.js 20+** | Uygulama | `node --version` |
| **Python 3.10+** | Yükleme/çıktı scriptleri | `python3 --version` |
| **Supabase hesabı** (ücretsiz) | Veritabanı + dosya deposu | https://supabase.com |
| **Vercel hesabı** (ücretsiz) | Siteyi yayınlamak | https://vercel.com |
| **GitHub hesabı** | Vercel kodu buradan çeker | https://github.com |
| Docker *(isteğe bağlı)* | Sadece [yerel deneme](#12-supabase-hesabı-olmadan-yerelde-deneme-ve-testler) ve testler için | `docker ps` |

**Boyut hesabı:** `sam3_cikti_v4` içinde incelenecek **20.329 kare** var (eğitim 16.093 + doğrulama 4.236).
- Görüntüler ~484 MB, birleşik maskeler kare başına ~2 KB (~45 MB). Toplam **~530 MB**.
- Bu, Supabase ücretsiz planının 1 GB Storage sınırına sığar.
- Overlay, json ve tekil maske klasörleri yüklenmez.

## 3. Supabase projesini aç

1. https://supabase.com adresinde giriş yap → **New project**.
2. **Name:** örneğin `segswipe`.
3. **Database password:** güçlü bir şifre koy ve bir yere kaydet. Bu uygulama o şifreyi kullanmaz, ama ileride lazım olabilir.
4. **Region:** ekibe en yakın bölgeyi seç (Türkiye için **Central EU (Frankfurt)**).
5. **Create new project** de ve 1–2 dakika bekle.

## 4. Veritabanı şemasını kur

1. Supabase panelinde soldaki menüden **SQL Editor**'ü aç → **New query**.
2. Bu projedeki [`supabase/schema.sql`](supabase/schema.sql) dosyasını aç, **tamamını** kopyalayıp editöre yapıştır.
3. **Run**'a bas. "Success. No rows returned" görmelisin.

Bu adım şunları kurar:
- `samples`, `votes`, `assignments` tabloları
- örnek dağıtma ve oy fonksiyonları
- güvenlik kuralları (RLS)
- `dataset` adında **private** bir Storage bucket'ı

Dosya tekrar çalıştırılabilir; şemayı güncellemen gerekirse aynı adımı yinelemen yeterli.

> **Güncelleme yaptıysan:** uygulamanın yeni sürümü şemaya yeni fonksiyonlar ekleyebilir (ör. giriş denemesi sınırı, yetkili kontrolü). Kodu yayınladıktan sonra `schema.sql`'i **tekrar çalıştır**; çalıştırılana kadar bu özellikler devre dışı kalır.

> **Kontrol:** Sol menü → **Storage**'da `dataset` bucket'ı görünmeli ve "Public" **olmamalı**.

## 5. Anahtarları al ve `.env.local` dosyasını yaz

1. Supabase panelinde **Project Settings → API Keys**'e git.
   - **Project URL**: `https://xxxx.supabase.co` (Project Settings → Data API sayfasında da yazar).
   - **Secret key** (`sb_secret_...`). Yoksa **Create new secret key**'e bas. Eski projelerde **Legacy API keys** sekmesindeki `service_role` anahtarı (`eyJ...`) da aynı işi görür.
2. Proje klasöründe `.env.example` dosyasını `.env.local` adıyla kopyala ve doldur:

```bash
cp .env.example .env.local
```

```ini
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=sb_secret_...      # GİZLİ — kimseyle paylaşma
SUPABASE_BUCKET=dataset
TEAM_PASSWORD=ekibe-verecegin-sifre
ADMIN_PASSWORD=sadece-senin-bilecegin-sifre
AUTHORITY_PASSWORD=                           # karar yetkilisi şifresi (boşsa ADMIN_PASSWORD)
SESSION_SECRET=...                            # aşağıdaki komutla üret
REQUIRED_VOTES=2                              # her örneğe kaç kişi baksın (1 veya 2)
LOCK_SECONDS=120                              # bir örnek bir kişiye kaç saniye kilitli kalsın
EXPECTED_SAMPLES=20329                        # toplam örnek sayısı (aşağıya bak)
```

`EXPECTED_SAMPLES`: bütün örnekler ayıklanınca ekranda konfetili bir kutlama çıkar. Yükleme yarım kalmışken ekip yüklenenleri bitirirse kutlama erken patlamasın diye beklenen toplam örnek sayısını buraya yaz (bilmiyorsan `0` bırak).

`AUTHORITY_PASSWORD`: karar yetkilisi isimleriyle (bkz. [10. adım](#10-yönetim-sayfası-admin)) giriş yapmak için ekip şifresine ek olarak sorulan şifre. Boş bırakılırsa `ADMIN_PASSWORD` kullanılır.

`SESSION_SECRET` için rastgele bir değer üret:

```bash
openssl rand -base64 32
```

> ⚠️ **Secret key** veritabanına tam erişim verir. Sadece `.env.local` dosyasında ve Vercel ayarlarında durmalı. `NEXT_PUBLIC_` ile başlayan bir değişkene asla koyma; Git'e de gönderme (`.gitignore` zaten engelliyor).

## 6. Uygulamayı kendi bilgisayarında çalıştır

```bash
cd segswipe
npm install
npm run dev
```

http://localhost:3000 adresini aç. Ekip şifresini gir, ardından ismini yaz. Henüz veri yüklemediysen "Tüm örnekler bitti" ekranı görünür; bu normal.

## 7. Veri setini yükle

Python ortamını bir kez kur:

```bash
cd segswipe
python3 -m venv scripts/.venv
scripts/.venv/bin/pip install -r scripts/requirements.txt
```

**Önce kuru deneme yap** (hiçbir şey yüklemez; maske önizlemelerini bir klasöre yazar):

```bash
scripts/.venv/bin/python scripts/upload_dataset.py \
  --data-dir ~/Desktop/sam3_cikti_v4 --dry-run --limit 20 --preview-dir /tmp/maske-onizleme
```

> ⚠️ **Ücretsiz planda yükleme ile ekip aynı anda çalışmasın.** Supabase'in ücretsiz planında Storage servisinin veritabanı bağlantı havuzu çok küçük. Büyük bir yükleme sürerken ekibin görselleri `429 too_many_connections` / `544 DatabaseTimeout` hatası alabilir ve site "çöktü" gibi görünür. Yüklemeyi ekip başlamadan önce ya da ara verdiğinde yap; ekip çalışırken gerekiyorsa `--workers 1` ya da `2` kullan. Yükleme Ctrl+C ile güvenle durdurulur ve aynı komutla kaldığı yerden devam eder.

**Asıl yükleme:**

```bash
scripts/.venv/bin/python scripts/upload_dataset.py --data-dir ~/Desktop/sam3_cikti_v4
```

Script şunları yapar:
- `data.yaml` dosyasındaki `train: egitim.txt` ve `val: dogrulama.txt` listelerini okur. Split bilgisi buradan gelir.
- `images/` içindeki symlink'leri takip eder ve gerçek JPEG'leri yükler.
- Her karenin nesne maskelerini (`masks/.../0123_00_gate.png`, `0123_01_gate_leg.png` …) **tek bir renkli, saydam PNG**'de birleştirir:
  - Sınıf renkleri [`config/classes.json`](config/classes.json) dosyasından gelir: gate sarı, gate_leg kırmızı, divider mor.
  - Nesne sınırlarına ince beyaz kontur çizilir ki üst üste binen maskeler ayırt edilsin.
  - Bir karenin PNG maskesi yoksa `labels/` içindeki YOLO-seg poligonlarından çizer (format dönüşümü).
- Paralel yükler (varsayılan 4 iş parçacığı). Hata alan istekleri artan aralıklarla 8 kez tekrar dener.

**Yarıda kalırsa** (internet koptu, Ctrl+C…) **aynı komutu tekrar çalıştır.** Tabloya girmiş örnekler atlanır, kaldığı yerden devam eder.

Diğer seçenekler:

| Seçenek | Ne yapar |
|---|---|
| `--list supheli.txt:supheli` | Başka bir liste dosyasını da yükle (birden çok kez verilebilir; verilirse data.yaml yerine bunlar kullanılır) |
| `--limit 100` | Sadece ilk 100 örnek |
| `--force` | Zaten yüklenenleri de yeniden yükle (ör. maske renklerini değiştirdikten sonra). Oylar silinmez. |
| `--workers 2` | Paralel yükleme sayısı (varsayılan 4). Ücretsiz planda 4'ü geçme; ekip çalışırken 2 ya da daha az kullan, en iyisi ekip ara verdiğinde yüklemek |

## 8. Vercel'e yayınla

1. **Kodu GitHub'a gönder** (private repo önerilir):
   ```bash
   cd segswipe
   git init && git add . && git commit -m "SegSwipe"
   # GitHub'da boş bir private repo aç, sonra:
   git remote add origin https://github.com/KULLANICI/segswipe.git
   git push -u origin main
   ```
   `.env.local`, `fake_dataset/` ve `scripts/.venv/` `.gitignore`'da olduğu için gönderilmez.
2. https://vercel.com → **Add New… → Project** → GitHub reposunu seç → **Import**.
3. **Framework Preset:** Next.js (otomatik seçilir). Diğer ayarlara dokunma.
4. **Environment Variables** bölümüne `.env.local` dosyasındaki değişkenlerin hepsini tek tek ekle (`AUTHORITY_PASSWORD` boş kalabilir).
5. **Deploy**'a bas ve 1–2 dakika bekle. `https://segswipe-xxx.vercel.app` gibi bir adres alacaksın.
6. *(Önerilir)* **Settings → Functions → Function Region**'ı Supabase ile aynı bölgeye al (Frankfurt için `fra1`), sonra **Deployments → … → Redeploy**. Böylece her kaydırma daha hızlı olur.

**GitHub'sız yol (Vercel CLI, bu projede kullanılan):**

```bash
npx vercel login                                   # tarayıcıda "Allow Access" ile onayla
npx vercel link --yes --project segswipe           # projeyi oluşturur/bağlar
printf '%s' "DEĞER" | npx vercel env add TEAM_PASSWORD production   # her değişken için
npx vercel deploy --prod                           # yayınla (kod değişince tekrar çalıştır)
```

[`vercel.json`](vercel.json) fonksiyonları Supabase'e yakın bölgede (`dub1`, Dublin) çalıştırır; Supabase projen başka bölgedeyse burayı değiştir. [`.vercelignore`](.vercelignore) `.env*` dosyalarının, sahte verinin ve Python ortamının yüklenmesini engeller.

> Env değişkenlerinden birini sonradan değiştirirsen yeni değerin geçerli olması için **Redeploy** gerekir.
> `TEAM_PASSWORD` değişirse yalnızca yeni girişler etkilenir; açık oturumlar 30 gün geçerli kalır. Herkesi çıkarmak için `SESSION_SECRET`'ı değiştir.

## 9. Ekibe dağıt ve kullan

Ekibe **site adresini** ve **ekip şifresini** gönder. Her kişi:

1. Siteyi açar, ekip şifresini girer.
2. Listeden ismini seçer ya da yazar. **Her cihazda aynı ismi kullanmalı**, çünkü oylar isimle sayılır. Bilgisayar 30 gün boyunca hatırlar.
3. Kaydırmaya başlar. Üst çubukta şunlar görünür:
   - **Benim oyum**: kaç örneğe oy verdiği
   - **Bana kalan**: oylayabileceği kaç örnek kaldığı
   - **Ekip**: tamamlanan / toplam örnek sayısı

İpuçları:
- **Görünüm:** *Bindir* (görüntü + maske), *Görüntü* (sadece görüntü), *Maske* (sadece maske). Kaydırıcı maske opaklığını ayarlar. Bu ayarlar cihazda hatırlanır.
- Kartın altındaki etiketler o karede hangi sınıftan kaç nesne olduğunu gösterir.
- Yanlışlıkla mı kaydırdın? **↶** ya da `Z` son oyu geri alır ve o örnek yeniden gösterilir. Arka arkaya basınca geriye doğru gider.
- Sonraki 2 örnek önceden yüklenir, geçişler anında olur.
- Kart, görüntü **ve** maske ikisi de yüklenmeden gösterilmez ve oylanamaz (dönen simge görünür). Bir dosya gelmezse otomatik tekrar denenir; yine olmazsa kartta **Tekrar dene** ve **Atla (oy vermeden)** düğmeleri çıkar.
- Yeni bir sürüm yayınlandığında açık sayfalar bunu fark edip kendini yeniler (bekleyen oy varsa önce o gönderilir).
- **🏆 Sıralama** (`L`): kim kaç oy verdi, iyi/kötü/emin değil dağılımı, son oy zamanı, şu an aktif kişi sayısı ve ekip ilerlemesi; 15 saniyede bir canlı güncellenir. Bilgisayarda sağda sabit durur, telefonda sağdan kayarak açılır.
- **🎉 Kutlama:** bütün örnekler ayıklandığında (bkz. `EXPECTED_SAMPLES`) adres otomatik olarak `/?kutlama` olur, herkesin ekranında konfeti patlar ve dans eden bir GIF çıkar. Sayfa her açıldığında gösterilir; ✕ / **Kapat** / `Esc` ile kapatılınca o oturumda tekrar açılmaz. Önizlemek için adresin sonuna `?kutlama` ekle (ör. `https://SITEN.vercel.app/?kutlama`).
- Bir örnek ekrana gelince 2 dakika o kişiye ayrılır; sayfa açık kaldıkça bu süre otomatik uzar. Sayfayı kapatan kişinin örnekleri 2 dakika sonra başkasına geçer. **çıkış** düğmesi kilitleri hemen bırakır.
- Kartın üstünde "2. oy" yazıyorsa o örneğe daha önce başka biri bakmış demektir. İkinci oylar önce verilir ki örnekler çabuk tamamlansın.

## 10. Yönetim sayfası (`/admin`)

`https://SITEN.vercel.app/admin` adresini aç ve **admin şifresi**ni gir.

- **Özet kutuları:** toplam örnek, tamamlanan, anlaşmazlık, kötü, emin değil, eksik oy.
- **Kişi bazında oylar:** kim kaç oy verdi, iyi/kötü/emin değil dağılımı, son oy zamanı.
- **Listeler:** *Anlaşmazlık*, *Kötü*, *Emin değil*, *Admin kararı*, *Tümü*. Bir örneğe tıklayınca büyük görüntüleyici açılır (yakınlaştırma ve maske ayarları burada da var):
  - **✗ Kötü / ? Emin değil / ✓ İyi** (`←` `↑` `→`): nihai kararı admin verir; oyları ezer. Anlaşmazlık listesinde karar verilen örnek listeden düşer ve sıradaki açılır, böylece hızlıca ilerleyebilirsin.
  - **Admin kararını kaldır:** oylara geri döner.
  - **Oyları sıfırla → tekrar kuyruğa:** örneğin bütün oylarını siler; örnek ekibe yeniden gösterilir.
  - `J` / `K` sonraki / önceki örnek, `Esc` kapatır.
- **CSV indir:** her satır `sample_id, image_path, mask_path, split, sequence, votes, good, bad, unsure, status, final_decision` alanlarını içerir. `votes` alanı `Ayşe:good|Mehmet:bad` biçimindedir.

**Nihai karar nasıl verilir?**

| status | Ne zaman | final_decision |
|---|---|---|
| `admin` | Admin karar verdi | admin'in kararı |
| `agreed` | Yeterli oy var (`REQUIRED_VOTES`) ve hepsi aynı | o etiket |
| `disputed` | Oylar birbirini tutmuyor | boş: admin'in bakması lazım |
| `partial` | 2 oylu modda henüz tek oy var | şimdilik o oy |
| `pending` | Hiç oy yok | boş |

**Karar yetkilileri.** `authority_reviewers` tablosundaki isimlerin oyu başka bir oyla çeliştiğinde örnek anlaşmazlığa düşmez; yetkilinin oyu admin kararı olarak yazılır (`final_by = oy:<isim>`). Admin sayfasından verilen kararlar ezilmez. Supabase SQL Editor'da eklemek için:

```sql
insert into public.authority_reviewers (reviewer) values ('ayşe') on conflict do nothing;
```

İsimler büyük/küçük harf duyarsız karşılaştırılır. Bu isimlerle giriş yapmak ekip şifresine ek olarak **yetkili şifresi** (`AUTHORITY_PASSWORD`, boşsa `ADMIN_PASSWORD`) ister; böylece ekip şifresini bilen biri yetkili ismini yazarak karar veremez. Bir isim sonradan listeye eklenirse o isimle açık oturumlar en geç 1 dakika içinde kapanır ve yetkili şifresiyle tekrar giriş gerekir.

## 11. Sonuçları al: `export_results.py`

```bash
# Sadece CSV + listeler
scripts/.venv/bin/python scripts/export_results.py --out results

# + kötüleri çıkarılmış eğitim listeleri ve YOLO data.yaml
scripts/.venv/bin/python scripts/export_results.py --out results --data-dir ~/Desktop/sam3_cikti_v4

# + dosyaları good/ bad/ unsure/ disputed/ klasörlerine ayır (symlink ya da copy)
scripts/.venv/bin/python scripts/export_results.py --out results --data-dir ~/Desktop/sam3_cikti_v4 \
  --mode symlink --drop bad,disputed
```

Çıktılar:
- `results/results.csv`: admin sayfasındaki CSV ile aynı.
- `results/lists/{good,bad,unsure,disputed,pending}.txt`: `elenen.txt` ile aynı biçimde (`1017_0040/camera_front/frames/0124.jpg`).
- `results/egitim.txt`, `results/dogrulama.txt`: orijinal listeler, `--drop` ile verilen kararlar çıkarılmış halde (varsayılan: sadece `bad`).
- `results/data.yaml`: bu temiz listeleri gösterir, doğrudan YOLO eğitiminde kullanılabilir:
  ```bash
  yolo segment train data=results/data.yaml ...
  ```
- `--mode symlink|copy` verilirse: `results/<karar>/images|labels|masks/...` (YOLO düzeninde).
- `--strict`: tek oyu olan örnekleri "karar verilmemiş" (pending) sayar.

### Yeni veri setine geçiş ve sıralama geçmişi

Her veri seti `datasets` tablosunda bir satırdır. `ended_at` boş olan satır şu anki settir ve sıralaması canlıdır. Biten setlerin sıralaması donmuş olarak saklanır ve sıralama panelindeki **Veri seti** seçicisinden görüntülenir.

```bash
python3 scripts/durum.py                                    # ilerleme özeti
python3 scripts/export_results.py --out yedek_<tarih>       # 1) sonuçları yedekle
python3 scripts/wipe_dataset.py                             # 2) ne silineceğini gör
python3 scripts/wipe_dataset.py --evet --yeni-ad "Set 3 — ..."   # 3) sıralamayı arşivle, sil, yeni seti aç
python3 scripts/upload_dataset.py --data-dir <yeni çıktı> --list egitim.txt:train   # 4) yeni veriyi yükle
```

`wipe_dataset.py` silmeden önce `archive_current_dataset()` ile sıralamayı ve sayıları dondurur. Şemayı eski bir kurulumda güncellemek için `datasets` bölümünü SQL Editor'da çalıştır.

## 12. Supabase hesabı olmadan yerelde deneme ve testler

Docker kuruluysa Supabase'in bir kopyası kendi bilgisayarında çalışabilir:

```bash
npm run db:start        # ilk seferde Docker imajlarını indirir (birkaç dakika)
npm run db:schema       # şemayı yerel veritabanına kur
```

`.env.local` dosyasını yerel adreslere göre yaz:

```ini
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=sb_secret_...   # yerel anahtar, aşağıdaki komutla öğren
```

```bash
docker exec supabase_kong_segswipe sh -c "grep -o 'sb_secret_[A-Za-z0-9_-]*' /home/kong/kong.yml | head -1"
```

Diğer değişkenler 5. adımdaki gibi doldurulur. Ardından sahte bir veri seti üret, yükle ve dene:

```bash
scripts/.venv/bin/python scripts/make_fake_dataset.py --out fake_dataset --frames 20   # 40 kare, ~%30'u bilerek bozuk
scripts/.venv/bin/python scripts/upload_dataset.py --data-dir fake_dataset
npm run dev
```

**Testler** (yerel veritabanı açıkken):

```bash
npm test
```

Testler geçici bir veritabanı açar ve sonunda siler; mevcut verine dokunmaz. Kapsadıkları:
- örnek atama: 1 ve 2 oylu mod, kilit süresi, öncelik, admin kararı
- **20 kişinin aynı anda istek attığı yarış testi**
- oy verme, oyu değiştirme, tekrar oyu engelleyen unique kısıtı, eşzamanlı oylar
- geri alma
- sonuç/durum hesaplama
- anon anahtarın hiçbir şeye erişememesi
- swipe eşikleri, cookie imzası ve CSV kaçışları

Başka bir Postgres'e karşı çalıştırmak için: `TEST_DATABASE_URL=postgresql://... npm test`.

Bitince: `npm run db:stop`.

## 13. Sorun giderme

| Belirti | Çözüm |
|---|---|
| Sitede "Eksik environment değişkeni: …" hatası | Vercel → Settings → Environment Variables'a ekle, sonra **Redeploy** |
| `claim_samples: Could not find the function …` | [4. adımı](#4-veritabanı-şemasını-kur) yap (şema kurulmamış) |
| `permission denied for function …` | Anahtar olarak **secret / service_role** kullandığından emin ol, *publishable / anon* değil |
| Görseller gelmiyor (kırık resim) | Storage'da `dataset` bucket'ı ve içinde `images/`, `masks/` var mı? `SUPABASE_BUCKET` doğru mu? |
| Kartlar uzun süre yükleniyor / "yüklenemedi" diyor, Vercel loglarında `Too many connections issued to the database` | Supabase ücretsiz plan Storage sınırı. Arka planda yükleme varsa durdur (Ctrl+C) ya da `--workers 1` ile sürdür; kalıcı çözüm Supabase'te ücretli plana geçmek |
| Bindir modunda sadece maske / sadece görüntü görünüyor | Sayfayı bir kez yenile (eski sürüm açık kalmış olabilir). Kullanıcı yanlışlıkla **Maske** ya da **Görüntü** görünümünü seçmiş olabilir; alttaki **Bindir**'e bas |
| Yükleme `HTTP 413` veriyor | Supabase → Storage → Settings'te dosya boyutu sınırını kontrol et |
| "Şu an sana verilecek örnek yok" ama kalan sayısı 0 değil | Kalan örnekler başkalarının ekranında kilitli ya da onların oyunu bekliyor; sayfa 20 saniyede bir kendiliğinden tekrar bakar |
| Aynı kişi iki farklı isimle görünüyor ("Ali" / "ali") | İsimler birebir karşılaştırılır. Herkese aynı yazmasını söyle; giriş ekranındaki isim listesinden seçmek en kolayı |
| Girişte "Çok fazla hatalı deneme" | Aynı IP'den 15 dakikada 10 yanlış şifre girilmiş; 15 dakika bekle. Hemen açmak için SQL Editor'da `delete from public.login_failures;` |
| Yetkili isimle girişte "yetkili şifresi" soruluyor | Beklenen davranış: `AUTHORITY_PASSWORD` (boşsa `ADMIN_PASSWORD`) gir |
| Supabase projesi "paused" | Ücretsiz projeler 1 hafta hiç kullanılmazsa durdurulur; panelden **Restore** et |

## 14. Teknik notlar

**Yarış durumu (race condition) olmadan atama.** `claim_samples()` Postgres fonksiyonu transaction düzeyinde bir advisory lock ile sıraya girer. Her çağrı birkaç milisaniye sürdüğü için 15 kişilik bir ekipte darboğaz oluşmaz, ama iki kişinin aynı anda aynı "boş" örneği alması imkânsız olur.

Kilitler, `samples` tablosundaki tek bir `assigned_to` sütunu yerine ayrı bir `assignments(sample_id, reviewer, assigned_at)` tablosunda tutulur. Sebebi: 2 oylu modda bir örneğe aynı anda iki farklı kişi bakabilmeli.

Kural şudur: `oy sayısı + başkalarındaki aktif kilit < REQUIRED_VOTES`.

Oy verme (`cast_vote`) şu üç işi tek transaction'da yapar:
1. oyu ekler ya da günceller,
2. `vote_count`'u yeniden hesaplar,
3. kilidi siler.

Aynı örneğe gelen eşzamanlı oylar satır kilidiyle sıraya girer.

**Storage yükünü azaltma.** İmzalı görsel linkleri 6 saat geçerli olacak şekilde üretilir ve sunucuda (Vercel fonksiyon örneği içinde) 5 saat önbellekte tutulur. Böylece her dosya için Storage'a tekrar tekrar imza isteği gitmez ve aynı dosya herkese aynı linkle verilir (tarayıcı/CDN önbelleği çalışır). Toplu imzalama kısmen başarısız olursa sadece eksik kalan dosyalar yeniden denenir.

**Güvenlik.**
- Tüm tablolarda RLS açık ve `anon`/`authenticated` için hiçbir politika yok. Fonksiyonların `EXECUTE` yetkisi de bu rollerden alınmış. Yani anon anahtarı sızsa bile hiçbir şey okunamaz.
- Gizli anahtar `server-only` modülünde durur ve istemci paketine girmesi derleme anında engellenir.
- Oturum, `SESSION_SECRET` ile imzalanmış (HS256) `httpOnly` bir cookie'dir. Ekip ve admin cookie'leri ayrıdır.
- Durum değiştiren isteklerde `Origin` ve `Sec-Fetch-Site` kontrol edilir.
- Yanlış şifre denemeleri yavaşlatılır ve sayılır: aynı IP'den 15 dakikada 10 hatalı deneme olursa (ekip, yetkili ve admin şifresi ayrı ayrı) giriş 15 dakika kapanır. Sayaç veritabanında (`login_failures`) tutulduğu için tüm Vercel örneklerinde ortaktır.
- Karar yetkilisi isimleri ayrı bir şifreyle korunur (bkz. [10. adım](#10-yönetim-sayfası-admin)).
- Sunucu hataları (5xx) istemciye sadece "Sunucu hatası" olarak döner; ayrıntı Vercel loglarındadır.
- Tüm sayfalarda güvenlik başlıkları gönderilir ([`next.config.ts`](next.config.ts)): Content-Security-Policy (görseller sadece Supabase ve kutlama GIF'i için Tenor'dan), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS. CSP derleme anında üretilir; Supabase özel bir alan adındaysa `SUPABASE_URL` derlemede tanımlı olmalı.
- Tüm Postgres fonksiyonları `search_path = ''` ile çalışır (Supabase linter uyarısı yok).

**Proje yapısı**

```
segswipe/
├── supabase/schema.sql        tablolar, fonksiyonlar, RLS, bucket
├── config/classes.json        sınıf adları ve maske renkleri (arayüz + upload ortak)
├── src/app/                   sayfalar (/, /login, /admin) ve API route'ları (/api/...)
├── src/components/            SampleCard (swipe + zoom), Reviewer, AdminDashboard …
├── src/lib/                   oturum, Supabase istemcisi, kuyruk, swipe kararı, CSV
├── scripts/                   upload_dataset.py, export_results.py, make_fake_dataset.py
└── tests/                     db.test.ts (Postgres fonksiyonları), lib.test.ts
```

**Sınıf veya renk değiştirmek:** [`config/classes.json`](config/classes.json) dosyasını düzenle, ardından `upload_dataset.py --force` ile maskeleri yeniden üret. Oylar korunur.
