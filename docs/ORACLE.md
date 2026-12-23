# Put ViralClip online for free with Oracle Cloud

You'll end up with the full app at an address like `https://203-0-113-7.sslip.io`. Everything happens in the browser, so a phone works, though a computer is easier. Plan about 30 minutes, plus the time Oracle takes to approve your account.

**What it costs:** nothing within Oracle's [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm): 2 Arm CPUs, 12 GB of memory and 200 GB of disk. Oracle asks for a bank card to check who you are.

## 1. Create an Oracle account

Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/). **Choose the home region carefully, because it can't be changed** and free servers only run there. In India, that's Mumbai or Hyderabad.

## 2. Create the network

1. In the [Oracle console](https://cloud.oracle.com), open the menu ☰ → **Networking** → **Virtual cloud networks**.
2. Choose **Start VCN Wizard** → **Create VCN with Internet Connectivity**. Name it `viralclip`, keep everything else, and create it.
3. Open the new network, then **Security Lists** (or the **Security** tab) → **Default Security List for viralclip** → **Add Ingress Rules**:

   | Field | Value |
   |---|---|
   | Source CIDR | `0.0.0.0/0` |
   | IP Protocol | TCP |
   | Destination Port Range | `80,443` |

   Leave the source port empty. This lets people reach the website. Do it before the next step, so that HTTPS works on the first try.

## 3. Create the server

Open the menu ☰ → **Compute** → **Instances** → **Create instance**:

1. **Image:** Canonical Ubuntu 24.04 (not Minimal).
2. **Shape:** Ampere → `VM.Standard.A1.Flex`, with **2 OCPUs and 12 GB** of memory. It should say "Always Free-eligible".
3. **Networking:** the existing network `viralclip`, its **public subnet**, and **Automatically assign public IPv4 address** switched on.
4. **SSH keys:** let Oracle generate a pair and **download the private key**. You only need it if something goes wrong, but you can't download it later.
5. **Boot volume:** set a custom size of 100 GB. Up to 200 GB is free, and videos need room.
6. **Advanced options → Management → Initialization script → Paste cloud-init script.** Paste this with your own email and password:

   ```sh
   #!/bin/bash
   export ADMIN_EMAIL='you@example.com'
   export ADMIN_PASSWORD='choose-a-password-of-10-or-more-characters'
   curl -fsSL https://raw.githubusercontent.com/frknfrq1234/Clipping-/main/scripts/install.sh | bash
   ```

   The password can't contain `'` or `\`.
7. Choose **Create**.

If Oracle answers **"Out of capacity"**, its free servers are all taken for now. Try again later, or pick another availability domain if your region has more than one.

## 4. Open your site

1. Copy the server's **Public IP address** from its page.
2. Wait about 15 minutes for the installation.
3. Replace the dots with dashes and add `.sslip.io`. For `203.0.113.7`, open `https://203-0-113-7.sslip.io`.
4. Sign in with the email and password from the script, then **change the password under Settings → Account**, because Oracle keeps a copy of the script in the server's details.
5. If only you will use the app, turn off **Admin → Settings → Anyone can create an account**.

The first video takes longer, because the server downloads its speech model.

## If it doesn't open

- **It never loads:** check the rules from step 2. Port 80 is needed too, not only 443.
- **The browser warns about the certificate:** the server is still trying to get one. If the ports were closed at first, it can take a few hours. Restarting the server from Oracle's page makes it try again straight away.
- **Still no certificate:** free `sslip.io` names share a weekly limit with everyone who uses them. Create a free name at [duckdns.org](https://www.duckdns.org) that points at your server, then run the installer with that name, as below.
- **To see what happened,** connect with the key you downloaded and read the log:

  ```sh
  ssh -i your-key.key ubuntu@203.0.113.7
  sudo tail -50 /var/log/viralclip-install.log
  sudo tail -50 /var/log/cloud-init-output.log
  ```

## Later

Connect with SSH as above, then:

```sh
# Update to the newest version. Settings and videos are kept.
curl -fsSL https://raw.githubusercontent.com/frknfrq1234/Clipping-/main/scripts/install.sh | sudo bash

# Move to your own domain, once it points at the server
curl -fsSL https://raw.githubusercontent.com/frknfrq1234/Clipping-/main/scripts/install.sh | sudo DOMAIN=clips.example.com bash
```

**Oracle may take back servers that sit idle.** Its rule looks at a week in which CPU, network and memory use all stay under 20%, which can happen if you rarely use the app. Accounts upgraded to Pay As You Go still aren't charged within the free limits; if you upgrade, set a budget alert first. Either way, download the clips you want to keep.

Connecting AI, Buffer and ChatGPT is described in [DEPLOYMENT.md](DEPLOYMENT.md#connecting-services).
