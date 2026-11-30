# The Journeyman AI mentor

Journeyman can serve an AI mentor, it is a completely optional download. It is a language model that answers
questions about the reading on screen, your own code and your terminal output. It gives hints and questions in place
of finished solutions. It runs on your computer, served by llama.cpp on 127.0.0.1.

The mentor is off on a fresh install, and the reader, the editor and the terminal work without it. When you turn it
on, the app checks what your computer can run and lists only the models that fit, with one marked as recommended.
Nothing downloads until you choose a model and press Download. Each download is checked against a pinned SHA-256
before the app uses it. With the Network connection setting unchecked, the app makes no network request at all and
cannot download the model.
