# Week 1 — Failover pada stack utama

Folder ini tidak membuat atau men-deploy stack baru. Tes k6 diarahkan ke situs utama `http://192.168.56.102:8080`.

## Langkah demo

1. Di Node 1 (manager), pastikan stack utama berjalan dan lihat nama service:

   ```sh
   docker stack ls
   docker service ls
      
   docker service ps streamfix_stack_backend
   ```

   Kalau nama stack berbeda, ganti `streamfix_stack_frontend` dan `streamfix_stack_backend` sesuai nama dari `docker service ls`. Pastikan ada task yang sedang `Running` di Node 2 sebelum mematikannya.

2. Di terminal Node 1 lain, pantau node dan task:

   ```sh
   watch -n 2 'docker node ls; docker service ls; docker service ps streamfix_stack_frontend; docker service ps streamfix_stack_backend'
   ```

3. Dari komputer yang sudah terpasang k6, jalankan dari root workspace:

   ```sh
   k6 run week1/k6.js
   ```

   Target di file adalah `192.168.56.102:8080`. Beban naik bertahap sampai 500 VU, bertahan 2 menit, lalu turun. Matikan Node 2 secara manual saat beban sudah mencapai 500 VU dan sedang bertahan.

4. Matikan Node 2 melalui konsol VM/mesin lab atau putuskan koneksi jaringannya. Jangan matikan Node 1. Di terminal pemantauan, cari task lama di Node 2 (misalnya `Shutdown`/`Failed`) dan task pengganti `Running` di node sehat. Catat juga `docker service ls` dan hasil k6.

5. Setelah demo, hidupkan kembali Node 2 dan pastikan `docker node ls` menunjukkan `Ready` dan `Active`.

## Penting: cek penempatan task

Frontend utama dikonfigurasi dengan 3 replika dan preferensi `spread` berdasarkan hostname. Saat ketiga node tersedia, cek bahwa ada satu task frontend `Running` di setiap node. Batas maksimum replika per node sengaja tidak dipasang, supaya Swarm boleh menaruh task pengganti di Node 1 atau Node 3 jika Node 2 mati.

Backend utama masih memiliki 2 replika yang dikunci ke `node1` di `docker-compose.yml`. Karena itu, saat Node 2 mati yang dapat dijadwalkan ulang adalah task frontend yang berada di Node 2; backend tidak akan pindah dari Node 1. File k6 hanya mengirim request dan tidak mengubah aturan penempatan service.

Tes 500 VU dapat membebani aplikasi. Jalankan hanya pada cluster lab terisolasi yang memang diizinkan untuk mengalami gangguan.
