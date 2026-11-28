# rondon.ia — CLI Agêntico Muito Verde

Interface de linha de comando agêntica da **Muito Verde** (TypeScript + Ink).

## Instalação Global (Windows, Linux e macOS)

Requer **Node.js 20+**.

```bash
npm install -g rondon
```

Via GitHub (alternativa antes da publicação no npm):

```bash
npm install -g https://github.com/muitoverde/rondon-cli/archive/refs/heads/main.tar.gz
```

## Autenticação

```bash
rondon login
```

O comando abre o **CRM Muito Verde** (`https://admin.muitoverde.com.br/cli-login`) para gerar o código único (`MV-XXXX-XXXX`).

Para apontar para uma instância específica:

```bash
rondon login --server https://rondon-orc-m66yxzdiaa-uc.a.run.app
```

## Uso

- Modo interativo (TUI):

```bash
rondon
```

- Modo headless (instrução única):

```bash
rondon -p "Resuma os projetos ativos"
```

- Selecionar modelo/perfil:

```bash
rondon -m rondon-0.1 -p "Liste os modelos disponíveis"
```
