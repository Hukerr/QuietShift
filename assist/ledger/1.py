from expense_tracker.models import format_cents

LABEL = '支出总览'
TINT = '#187260'


def summary(items):
    return '支出合计     ¥ ' + format_cents(sum(e.amount_cents for e in items))
