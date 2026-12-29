def attach(root, session):
    from desk import Ledger
    book = Ledger(root, session.version, session.origin, session.home)
    session.activate = book.active
    session.actions['memo'] = lambda _: book.raise_panel()
    session.actions['sample'] = lambda _: book.sample()
