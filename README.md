radare2-webui
=============

![ci](https://github.com/radareorg/radare2-webui/workflows/ci/badge.svg)
![CodeQL](https://github.com/radareorg/radare2-webui/workflows/CodeQL/badge.svg)
[![Code Climate](https://codeclimate.com/github/radare/radare2-webui/badges/gpa.svg)](https://codeclimate.com/github/radare/radare2-webui)

This repository contains the different WebUIs for radare2:
* `enyo` enyo (mobile)
* `m` material (responsive)
* `p` panels (desktop)
* `t` tiles (legacy)

# Install

First, you should install [radare2](https://github.com/radare/radare2), then `r2pm` will handle this for you:

```console
$ r2pm -i www-enyo
$ r2pm -i www-m
$ r2pm -i www-p
$ r2pm -i www-t
```

This process will install the proper UI by downloading the latest version available.

## Troubleshooting

The Web UIs (/m specifically) are using some tools that require an updated version of `node`, so if you encounter the following error, you should consider an update.

```console
~/radare2-webui/www/m/node_modules/gulp-google-webfonts/index.js:209
request.name = path.posix.join(options.fontsDir, request.name);
TypeError: Cannot call method 'join' of undefined
```

Updating node is easy, I recommand you to follow this [article](https://davidwalsh.name/upgrade-nodejs):

```shell
sudo npm cache clean -f
sudo npm install -g n
sudo n stable
```

# Use it

You can run one of the UI by typing the following command with: `enyo`, `m`, `p` and `t`.

```shell
$ r2 -q -e http.ui=<UI> -c=H /bin/ls
```

For a local Panels build, run `make panel` followed by `make runp`. Panels opens
at the current seek using the session’s existing analysis. Select **Analyze binary**
under Disassembler **Actions** to discover functions, or use **Refresh** to pick up changes
made in the r2 session. In **Settings**, the **Interface** and **Syntax palette**
controls adjust the layout and disassembly colors independently.

Scroll in either direction in the Disassembler or Hex Dump to load neighboring
data. In Hex Dump, use **Define struct** to enter a C declaration and **Map
struct** to attach it to the selected bytes. Expand **Mapped structs** to inspect
and navigate fields. Decompiler syntax colors follow the active radare2 palette.
Right-click a code line or listing row for its actions, or press Shift+F10
on a focused row control. The Functions menu can rename a function, copy its
address, and open it in another view.

The Entropy tab’s **Algorithm** selector switches between radare2’s `p=` views.
Choose a mapped region for block metrics, or use **Filesystem allocation** with
the current filesystem mount.

# Uninstall

To uninstall an UI, you can use this command.

```shell
$ r2pm -u <package>
```

# Soon...

You will soon be able to chose between a global installation or an installation from your home directory with `-g` option.

Also, we will propose you to install the last released version from a tarball with a specific option. 

# Contribute

If you want to contribute, you should [read this](https://github.com/radare/radare2-webui/blob/master/CONTRIBUTING.md) to know how to set your environment.
